import { randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import { realpath } from 'node:fs/promises';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { prepareProjectAttachment, type ProjectAttachment } from './agent-project-context.js';
import { sep } from 'node:path';
import { IndexError } from '@blockbase/core';
import { z } from 'zod';
import { UnsupportedCapability, connectAgent, type AgentAdapter, type AgentEvent } from './agent-connection.js';
import { AgentAdaptationError, applyAgentAdaptation, destinationSchema, prepareAgentAdaptation, resolveDestination, type AgentDestination } from './agent-adaptation.js';
import { agentContextSchema, blockPinSchema, resolveAgentContext, type AgentTurnContext, type BlockPin } from './agent-turn-context.js';
import { READ_TOOLS } from './agent-tool-evidence.js';

export type { ProjectAttachment } from './agent-project-context.js';
export type { AdaptationReview, AdaptationOutcome } from './agent-adaptation.js';
export type { AgentContextRequest, AgentTurnContext } from './agent-turn-context.js';
export type { AgentToolActivity } from './agent-tool-evidence.js';

const API = '/api/agent/v1/sessions';
const MAX_SESSIONS = 4;
const CANCEL_GRACE = 3_000;
const REPLAY_LIMIT = 256;
const MAX_STREAM_QUEUE = 4 * 1024 * 1024;
const TURN_LIMIT = 1024;

const optionsSchema = z.object({
  catalogRoot: z.string().min(1),
  workspace: z.string().min(1),
  destination: destinationSchema.optional(),
  destinations: z.array(destinationSchema).max(8).optional(),
  port: z.number().int().min(0).max(65535).default(0),
  adapter: z.object({
    id: z.string().min(1).max(128),
    command: z.string().min(1),
    args: z.array(z.string()).optional(),
    env: z.record(z.string()).optional(),
    modeId: z.string().min(1).optional(),
  }).strict(),
}).strict();

export type AgentHostOptions = { catalogRoot: string; workspace: string; port?: number; adapter: AgentAdapter; destination?: AgentDestination; destinations?: AgentDestination[] };
type Agent = Awaited<ReturnType<typeof connectAgent>>;
type EventEnvelope = AgentEvent & { v: 1; sessionId: string; seq: number; turnId: string };
type Turn = { id: string; cancelTimer?: NodeJS.Timeout; cancelling: boolean; context?: AgentTurnContext };
type Session = {
  id: string;
  token: string;
  agent: Agent;
  active?: Turn;
  preparing?: boolean;
  proposal?: { bundleId: string; block: BlockPin; destinationId: string };
  attachment?: { id: string; destinationId: string; project: ProjectAttachment };
  review?: Awaited<ReturnType<typeof prepareAgentAdaptation>>;
  disconnected: boolean;
  events: EventEnvelope[];
  subscribers: Set<ServerResponse>;
  turns: Map<string, { id: string; signature: string }>;
  seq: number;
};

class HttpError extends Error {
  constructor(readonly status: number, readonly code: string) { super(code); }
}

function send(res: ServerResponse, status: number, body: unknown) {
  res.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(body));
}

async function readBody<T>(req: IncomingMessage, schema: z.ZodType<T>): Promise<T> {
  if (req.headers['content-type']?.split(';')[0].trim().toLowerCase() !== 'application/json') {
    throw new HttpError(415, 'json_required');
  }
  const chunks: Buffer[] = [];
  let length = 0;
  // Leaving the iterator early must preserve the socket long enough to send the 413.
  for await (const chunk of req.iterator({ destroyOnReturn: false })) {
    length += chunk.length;
    if (length > 65_536) {
      req.resume();
      throw new HttpError(413, 'request_too_large');
    }
    chunks.push(chunk);
  }
  try {
    return schema.parse(JSON.parse(Buffer.concat(chunks).toString('utf8')));
  } catch {
    throw new HttpError(400, 'invalid_request');
  }
}

function authorized(req: IncomingMessage, token: string) {
  const actual = Buffer.from(req.headers.authorization ?? '');
  const expected = Buffer.from(`Bearer ${token}`);
  return actual.length === expected.length && timingSafeEqual(actual, expected);
}

function writeEvent(res: ServerResponse, event: EventEnvelope) {
  if (res.writableLength >= MAX_STREAM_QUEUE) {
    res.destroy();
    return;
  }
  res.write(`id: ${event.seq}\ndata: ${JSON.stringify(event)}\n\n`);
}

function publish(session: Session, turn: Turn, event: AgentEvent) {
  const envelope: EventEnvelope = {
    ...event, v: 1, sessionId: session.id, turnId: turn.id, seq: ++session.seq,
  };
  session.events.push(envelope);
  if (session.events.length > REPLAY_LIMIT) session.events.shift();
  for (const res of session.subscribers) writeEvent(res, envelope);
}

function finish(session: Session, turn: Turn, payload: Extract<AgentEvent, { type: 'turn.finished' }>['payload']) {
  if (session.active !== turn) return;
  clearTimeout(turn.cancelTimer);
  session.active = undefined;
  if (payload.reason !== 'completed') {
    session.proposal = undefined;
    session.review = undefined;
  }
  publish(session, turn, { type: 'turn.finished', payload });
}

export type AgentBrowserSurface = (req: IncomingMessage, res: ServerResponse, startupToken: string) => boolean;

export async function startAgentHost(input: AgentHostOptions, browserSurface?: AgentBrowserSurface) {
  const { adapter, port, catalogRoot, workspace, destination: requestedDestination, destinations: requestedDestinations } = optionsSchema.parse(input);
  const [catalog, cwd] = await Promise.all([realpath(catalogRoot), realpath(workspace)]);
  const configured = requestedDestinations ?? (requestedDestination ? [requestedDestination] : []);
  const resolved = await Promise.all(configured.map(resolveDestination));
  const destinations = new Map(resolved.map((destination) => [destination.id, destination]));
  if (destinations.size !== resolved.length || resolved.some((destination) => [catalog, cwd].some((root) =>
    root === destination.path || root.startsWith(destination.path + sep) || destination.path.startsWith(root + sep)))) {
    throw new AgentAdaptationError('unsafe_destination');
  }
  let destinationBusy = false;
  const token = randomBytes(32).toString('base64url');
  const sessions = new Map<string, Session>();
  const lifetime = new AbortController();
  let authority = '';
  const setups = new Set<Promise<void>>();

  async function createSession(req: IncomingMessage, res: ServerResponse) {
    const { adapterId } = await readBody(req, z.object({ adapterId: z.string() }).strict());
    if (adapterId !== adapter.id) throw new HttpError(422, 'unsupported_capability');
    if (lifetime.signal.aborted) throw new HttpError(503, 'host_closing');

    let session: Session | undefined;
    const aborted = new AbortController();
    const onClose = () => aborted.abort();
    res.once('close', onClose);
    try {
      const agent = await connectAgent(adapter, cwd, catalog, (event) => {
        if (!session?.active) return;
        const context = session.active.context;
        if (event.type === 'tool.finished' && event.payload.result?.kind === 'adaptation'
            && context?.view === 'block' && context.destinationId && destinations.has(context.destinationId)) {
          session.proposal = { bundleId: event.payload.result.bundleId, block: context.block, destinationId: context.destinationId };
          session.review = undefined;
        }
        publish(session, session.active, event);
      }, () => {
        if (!session) return;
        session.disconnected = true;
        if (session.active) finish(session, session.active, { reason: 'disconnected' });
        for (const subscriber of session.subscribers) subscriber.end();
      }, AbortSignal.any([lifetime.signal, aborted.signal]), resolved);
      if (lifetime.signal.aborted || aborted.signal.aborted || agent.disconnected()) {
        await agent.stop(false);
        throw new HttpError(502, 'adapter_unavailable');
      }
      session = {
        id: randomUUID(), token: randomBytes(32).toString('base64url'), agent, disconnected: false,
        events: [], subscribers: new Set(), turns: new Map(), seq: 0,
      };
      sessions.set(session.id, session);
      send(res, 201, {
        sessionId: session.id, token: session.token,
        capabilities: { protocolVersion: 1, stream: true, cancel: true, readTools: READ_TOOLS },
      });
    } catch (error) {
      if (error instanceof UnsupportedCapability) throw new HttpError(422, 'unsupported_capability');
      throw new HttpError(502, 'adapter_unavailable');
    } finally {
      res.off('close', onClose);
    }
  }

  async function closeSession(session: Session) {
    session.disconnected = true;
    if (session.active) finish(session, session.active, { reason: 'disconnected' });
    for (const subscriber of session.subscribers) subscriber.end();
    await session.agent.stop(true);
    sessions.delete(session.id);
  }

  async function handle(req: IncomingMessage, res: ServerResponse) {
    if (req.headers.host !== authority || (req.headers.origin !== undefined && req.headers.origin !== `http://${authority}`)) {
      throw new HttpError(403, 'untrusted_origin');
    }
    const path = req.url ?? '';
    if (req.method === 'GET' && browserSurface?.(req, res, token)) return;
    if (req.method === 'POST' && path === API) {
      if (!authorized(req, token)) throw new HttpError(401, 'unauthorized');
      if (sessions.size + setups.size >= MAX_SESSIONS) throw new HttpError(429, 'session_limit');
      const setup = createSession(req, res);
      setups.add(setup);
      try {
        return await setup;
      } finally {
        setups.delete(setup);
      }
    }
    const projectRoute = /^\/api\/agent\/v1\/sessions\/([a-f0-9-]+)\/project-context(?:\/([a-f0-9-]+))?$/.exec(path);
    if (projectRoute && (req.method === 'POST' || req.method === 'DELETE')) {
      const session = sessions.get(projectRoute[1]);
      if (!session || !authorized(req, session.token)) throw new HttpError(401, 'unauthorized');
      if (req.method === 'DELETE' && projectRoute[2]) {
        if (session.attachment?.id === projectRoute[2]) session.attachment = undefined;
        send(res, 200, { cleared: true });
        return;
      }
      if (req.method !== 'POST' || projectRoute[2]) throw new HttpError(404, 'unknown_route');
      const { destinationId } = await readBody(req, z.object({ destinationId: z.string().max(80) }).strict());
      const destination = destinations.get(destinationId);
      if (!destination) throw new HttpError(409, 'destination_changed');
      if (session.disconnected || session.active || session.preparing) throw new HttpError(409, 'turn_in_progress');
      session.preparing = true;
      session.attachment = undefined;
      try {
        const project = await prepareProjectAttachment(destination).catch(() => {
          throw new HttpError(409, 'project_context_unavailable');
        });
        if (res.destroyed || session.disconnected) return;
        session.attachment = { id: randomUUID(), destinationId, project };
        send(res, 200, session.attachment);
      } finally {
        session.preparing = false;
      }
      return;
    }
    const adaptationRoute = /^\/api\/agent\/v1\/sessions\/([a-f0-9-]+)\/adaptation\/(review|apply|cancel)$/.exec(path);
    if (req.method === 'POST' && adaptationRoute) {
      const session = sessions.get(adaptationRoute[1]);
      if (!session || !authorized(req, session.token)) throw new HttpError(401, 'unauthorized');
      const action = adaptationRoute[2];
      const { destinationId, block, reviewId } = await readBody(req, z.object({
        destinationId: z.string().min(1).max(80), block: blockPinSchema, reviewId: z.string().uuid().optional(),
      }).strict());
      const destination = destinations.get(destinationId);
      if (!destination) throw new HttpError(409, 'destination_changed');
      if (session.disconnected || session.active || session.preparing || destinationBusy) throw new HttpError(409, 'adaptation_busy');
      const proposal = session.proposal;
      if (!proposal || proposal.destinationId !== destinationId || proposal.block.componentId !== block.componentId || proposal.block.revisionId !== block.revisionId) {
        throw new HttpError(409, 'adaptation_stale');
      }
      if (action === 'cancel' || action === 'apply') {
        const approved = session.review;
        if (!approved || approved.review.id !== reviewId) throw new HttpError(409, 'adaptation_stale');
        session.review = undefined;
        if (action === 'cancel') {
          send(res, 200, { cancelled: true });
          return;
        }
        session.proposal = undefined;
        destinationBusy = true;
        try {
          send(res, 200, await applyAgentAdaptation(catalog, destination, approved));
        } catch (error) {
          if (error instanceof AgentAdaptationError) throw new HttpError(409, error.code);
          if (error instanceof Error && 'code' in error && ['ADAPT_STALE_REVISION', 'ADAPT_TARGET_CHANGED'].includes(String(error.code))) {
            throw new HttpError(409, 'adaptation_stale');
          }
          throw new HttpError(500, 'apply_failed_check_files');
        } finally {
          destinationBusy = false;
        }
        return;
      }
      destinationBusy = true;
      session.preparing = true;
      session.review = undefined;
      try {
        const prepared = await prepareAgentAdaptation(catalog, destination, block);
        if (session.disconnected || prepared.bundle.bundleId !== proposal.bundleId) throw new HttpError(409, 'adaptation_stale');
        session.review = prepared;
        send(res, 200, prepared.review);
      } catch (error) {
        if (error instanceof HttpError) throw error;
        throw new HttpError(409, error instanceof AgentAdaptationError ? error.code : 'adaptation_stale');
      } finally {
        session.preparing = false;
        destinationBusy = false;
      }
      return;
    }
    const route = /^\/api\/agent\/v1\/sessions\/([a-f0-9-]+)(?:\/(events|turns)(?:\/([a-f0-9-]+)\/cancel)?)?$/.exec(path);
    if (!route) throw new HttpError(404, 'unknown_route');
    const [, id, action, turnId] = route;
    const session = sessions.get(id);
    if (!session || !authorized(req, session.token)) throw new HttpError(401, 'unauthorized');

    if (req.method === 'DELETE' && !action) {
      await closeSession(session);
      res.writeHead(204, { 'Cache-Control': 'no-store' }).end();
      return;
    }
    if (req.method === 'GET' && action === 'events' && !turnId) {
      const cursor = Number(req.headers['last-event-id'] ?? 0);
      if (!Number.isSafeInteger(cursor) || cursor < 0 || cursor > session.seq) throw new HttpError(400, 'invalid_cursor');
      if (cursor < (session.events[0]?.seq ?? 1) - 1) throw new HttpError(409, 'replay_expired');
      if (session.subscribers.size >= 4) throw new HttpError(429, 'stream_limit');
      res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store' });
      res.flushHeaders();
      for (const event of session.events) {
        if (event.seq > cursor) writeEvent(res, event);
        if (res.destroyed) return;
      }
      if (session.disconnected) {
        res.end();
        return;
      }
      session.subscribers.add(res);
      res.once('close', () => session.subscribers.delete(res));
      return;
    }
    if (req.method === 'POST' && action === 'turns' && !turnId) {
      const { clientTurnId, text, context } = await readBody(req, z.object({
        clientTurnId: z.string().min(1).max(128), text: z.string().min(1).max(16_384), context: agentContextSchema.optional(),
      }).strict());
      const signature = JSON.stringify([text, context]);
      const prior = session.turns.get(clientTurnId);
      if (prior) {
        if (prior.signature !== signature) throw new HttpError(409, 'turn_id_conflict');
        send(res, 202, { turnId: prior.id });
        return;
      }
      if (session.disconnected) throw new HttpError(409, 'adapter_disconnected');
      if (session.active || session.preparing) throw new HttpError(409, 'turn_in_progress');
      if (session.turns.size >= TURN_LIMIT) throw new HttpError(429, 'turn_limit');
      session.preparing = true;
      let verified: AgentTurnContext | undefined;
      try {
        verified = context && await resolveAgentContext(catalog, context);
        if (verified?.view === 'block' && verified.destinationId) {
          const destination = destinations.get(verified.destinationId);
          if (!destination) throw new HttpError(409, 'destination_changed');
          verified.destinationLabel = destination.label;
        }
        if (context?.view === 'block' && context.projectAttachmentId) {
          const attachment = session.attachment;
          if (!attachment || attachment.id !== context.projectAttachmentId || attachment.destinationId !== context.destinationId) {
            throw new HttpError(409, 'project_context_expired');
          }
          verified!.project = attachment.project;
        }
        if (session.disconnected) throw new HttpError(409, 'adapter_disconnected');
        await session.agent.prepareContext(verified);
        if (session.disconnected) throw new HttpError(409, 'adapter_disconnected');
      } catch (error) {
        if (context?.view === 'block' && error instanceof IndexError) {
          throw new HttpError(409, 'selected_revision_unavailable');
        }
        throw error;
      } finally {
        session.preparing = false;
      }
      session.attachment = undefined;
      session.proposal = undefined;
      session.review = undefined;
      const turn = { id: randomUUID(), cancelling: false, context: verified };
      session.active = turn;
      session.turns.set(clientTurnId, { id: turn.id, signature });
      send(res, 202, { turnId: turn.id });
      if (verified) publish(session, turn, { type: 'turn.context', payload: verified });
      void session.agent.prompt(text, verified).then(({ stopReason }) => {
        finish(session, turn, { reason: stopReason === 'cancelled' ? 'cancelled' : 'completed', stopReason });
      }, () => {
        if (!session.disconnected && !session.agent.disconnected()) finish(session, turn, { reason: 'failed' });
      });
      return;
    }
    if (req.method === 'POST' && action === 'turns' && turnId) {
      const turn = session.active;
      if (turn?.id === turnId && !turn.cancelling) {
        turn.cancelling = true;
        const stop = () => {
          if (session.active !== turn) return;
          session.disconnected = true;
          finish(session, turn, { reason: 'cancelled' });
          for (const subscriber of session.subscribers) subscriber.end();
          void session.agent.stop(false).catch(() => undefined);
        };
        turn.cancelTimer = setTimeout(stop, CANCEL_GRACE);
        void session.agent.cancel().catch(stop);
      } else if (turn?.id !== turnId && ![...session.turns.values()].some((prior) => prior.id === turnId)) {
        throw new HttpError(404, 'unknown_turn');
      }
      send(res, 202, { turnId });
      return;
    }
    throw new HttpError(404, 'unknown_route');
  }

  const server = createServer({ requestTimeout: 15_000 }, (req, res) => {
    void handle(req, res).catch((error: unknown) => {
      if (!res.destroyed && !res.headersSent) {
        send(res, error instanceof HttpError ? error.status : 500, {
          error: { code: error instanceof HttpError ? error.code : 'internal_error' },
        });
      }
    });
  });
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, '127.0.0.1', () => {
      authority = `127.0.0.1:${(server.address() as AddressInfo).port}`;
      server.off('error', reject);
      resolve();
    });
  });
  let closing: Promise<void> | undefined;
  return {
    url: `http://${authority}`,
    token,
    close() {
      closing ??= (async () => {
        lifetime.abort();
        const stopped = new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
        const closed = [...sessions.values()].map(closeSession);
        server.closeAllConnections();
        await Promise.all([stopped, Promise.allSettled(setups), ...closed]);
      })();
      return closing;
    },
  };
}
