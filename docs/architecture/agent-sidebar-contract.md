# Blockbase agent sidebar contract

Status: ARK-451 loopback host, ARK-452 catalog sidebar, ARK-453 catalog tool results, ARK-454 reviewed adaptation, ARK-456 turn grounding, and ARK-457 project attachments implemented.

## Connection

Use Agent Client Protocol (ACP) v1 for the agent session and MCP for Blockbase tools. The sidebar calls the local Blockbase host. The host launches the configured agent over ACP stdio and provides a session-scoped MCP server in `session/new`. The agent calls that server and returns ACP text and tool updates. The host owns session identity, workspace selection, context and permissions. The browser holds no provider credentials and never spawns a process.

```mermaid
sequenceDiagram
  participant UI as Catalog sidebar
  participant Host as Blockbase host
  participant Agent as ACP agent
  participant Tools as Scoped Blockbase MCP
  UI->>Host: Create session and submit turn
  Host->>Agent: initialize, session/new with MCP server
  Host->>Agent: session/prompt
  Agent->>Tools: tools/call
  Tools-->>Agent: Structured result
  Agent-->>Host: session/update and prompt stop reason
  Host-->>UI: Ordered turn events
```

An ACP-speaking agent plugs in as a configured executable. A runtime with another protocol can join through an ACP adapter. MCP-only clients can continue to call Blockbase tools directly. They need an ACP adapter to participate in the sidebar's live session. External UI clients can drive a turn through the same Blockbase host endpoints as the sidebar.

## Host API v1

JSON requests and SSE use the same loopback address. The host checks the exact Host header and allows a browser Origin only when it matches that address. Use the startup bearer to create a session and the returned session bearer for every subsequent request, including the SSE fetch. The standalone listener has no web UI. When started by the catalog, it also serves the agent iframe on its own loopback origin. The catalog discovers the iframe URL and sends it the active block label and appearance. Provider credentials stay in the adapter process, and session bearers stay on the iframe origin. The browser bootstrap requires iframe navigation from the configured catalog URL.

One adapter, catalog root and working directory are configured by the host. Request bodies cannot override these values. The host retains up to 256 events per session and returns `409 replay_expired` if the client falls behind that window. A crashed adapter ends the SSE stream after its terminal event. Delete the session to release its slot.

| Operation | Contract |
|---|---|
| `POST /api/agent/v1/sessions` | Accept the configured `adapterId`. Run ACP `initialize` and `session/new`. Return Blockbase `sessionId`, session bearer `token`, and the host capabilities. Fail on incompatible version. Expose only features negotiated and enabled by Blockbase. |
| `POST /api/agent/v1/sessions/:id/turns` | Accept `clientTurnId`, `text`, and optional `context`. Return `turnId`. Accept one active turn per session and deduplicate equivalent retries by `clientTurnId`. An unavailable selected revision returns `409 selected_revision_unavailable` before the prompt reaches the agent. |
| `GET /api/agent/v1/sessions/:id/events` | SSE. Each envelope contains `v: 1`, `sessionId`, `seq`, `type`, payload and `turnId` for turn events. Replay retained events after `Last-Event-ID` or signal that a fresh state snapshot is required. |
| `POST /api/agent/v1/sessions/:id/turns/:turnId/cancel` | Send `session/cancel` for the active turn. Repeated cancels are safe. Wait for the terminal result, with a bounded grace period and process teardown if necessary. |
| `DELETE /api/agent/v1/sessions/:id` | Close via ACP when advertised, then reap the process and its scoped tools. |

Normalize ACP updates to `message.delta`, `tool.started`, `tool.updated`, `tool.finished`, and one terminal `turn.finished` with a reason such as completed, cancelled, failed or disconnected. Correlate each read tool with its ACP tool call ID. The host projects allowlisted inputs and results from the adapter's MCP tool updates. Search shows up to five matches with their component IDs and revision IDs. Inspection and package reads show a component reference and basic catalog metadata. Failures use fixed messages. The event stream carries no raw output, source files, assets, local paths from tool results, or diagnostics. Missing features return `unsupported_capability`; a busy session returns `turn_in_progress`. A child exit terminates the active turn as disconnected. A browser reconnect can read retained events without resubmitting a prompt.

A browser turn sends its view and, when selected, the exact component ID and immutable revision ID. The host verifies the revision belongs to the component and its source exists, then emits `turn.context` as the first event and passes the resolved snapshot to ACP. The scoped MCP server pins reads for the selected component, including alias lookups, to that revision and rejects conflicting revision arguments. With an empty selection, the host identifies the turn as unscoped and clears the previous pin. Named searches and reads of other components remain available. For a historical selection, package reads return the immutable source at the pinned revision. The component manifest describes the current catalog entry.

An independent terminal client can create a session, open its event stream, submit a prompt, observe streamed text and catalog tool completion, then cancel or close. The client only needs JSON and SSE. Run the same requests with a second ACP agent to verify portability through the host.

## Start the host from a terminal

Build with `pnpm --filter @blockbase/mcp build`. Run `node packages/mcp/dist/agent-host-cli.js /path/to/host.json` from the repository, or `blockbase-agent-host /path/to/host.json` from the installed MCP package. Use an existing disposable catalog and a separate working directory.

```json
{
  "catalogRoot": "/absolute/path/to/catalog",
  "workspace": "/absolute/path/to/workspace",
  "adapter": {
    "id": "claude",
    "command": "/absolute/path/to/claude-agent-acp",
    "modeId": "default"
  }
}
```

The startup line contains the loopback URL and bearer. Keep it in the current terminal. Optional adapter `env` replaces the inherited environment. Supply an isolated Claude configuration when exercising the adapter. The executable is trusted local code and can act with the process account's permissions.

Send JSON `{"adapterId":"claude"}` to the create endpoint with the startup bearer. Open `GET /api/agent/v1/sessions/<sessionId>/events` with the session bearer using `curl -N`. From another terminal, send `{"clientTurnId":"first","text":"Find the Fixture Card in the catalog."}` to the turn endpoint. Cancel using the returned turn ID or delete the session when done. An independent driver needs only HTTP, JSON and SSE.

Run the deterministic terminal fixture with `node --test packages/mcp/test/agent-host.test.mjs` after building. It imports a React component into a disposable catalog and retrieves it through the actual scoped MCP subprocess.

## Connect the catalog sidebar

Set `BLOCKBASE_AGENT_CONFIG` to a JSON file containing the `workspace` and `adapter` fields from the example above, then launch `blockbase ui`. The host uses the catalog that the UI opened. Open the UI using its reported `127.0.0.1` URL. On an unconfigured catalog, the Agent tab shows how to connect a host.

Switch between the sidebar's Catalog and Agent tabs with Left and Right arrows or Home and End. In Agent, choose **Connect agent**, enter a message, and choose **Send**. **Stop** cancels the turn while keeping its prompt, any partial answer, and earlier turns visible. **Retry message** sends the latest stopped or failed prompt again. Switching tabs keeps the active block, preview and conversation mounted.

Search and inspection links open the current catalog preview in the main pane while keeping the agent conversation in view. Tool cards show which revision was returned. The composer shows the current selection and its revision. Each sent turn keeps the verified selection it used. Switching blocks or retrying applies the current selection to the next turn. Uncheck **Include view details** to omit theme, preview, collection, and configured-workspace details while keeping the selected block pinned. The host shares a workspace label without its filesystem path.

Run `pnpm --filter @blockbase/preview test` for the deterministic browser-facing integration fixture. It starts an isolated panel origin, verifies the iframe boundary, and streams a real MCP result from a disposable catalog through a fixture adapter.

## Review project context

Configure multiple destinations with `destinations`, an array of the same objects accepted by the single `destination` setting. Select a block and destination, then choose **Review project context**. The review shows the exact framework, component conventions and supported CSS tokens that can be sent, with project-relative source references. It includes up to 20 supported CSS tokens and excludes free-form values, raw file contents, secret-like token names and paths that resolve outside the destination.

**Attach to next turn** stages that exact snapshot for one send. Selecting a different destination clears the staged attachment. A sent turn displays its own snapshot under **Shared project context**. Clearing an attachment affects future turns. Previously sent context remains in the conversation history.

## Review and apply an adaptation

Add an optional `destination` object to `BLOCKBASE_AGENT_CONFIG` with `id`, `label`, and an absolute `path` outside the catalog and agent working directory. Optional `checks` lists exact detected project commands the host may run after approval. Optional `previewUrl` links to an already configured loopback destination preview. The destination's preview app must import the resulting component.

Choose a block and select the destination in the sidebar. Ask Claude to prepare its adaptation, then choose **Preview adaptation**. Expand a proposed file to see the diff and full proposed contents. The review also shows replacements, dependencies, diagnostics, and post-apply commands. **Cancel review** discards its approval token. **Approve and apply** uses that exact review and rechecks source and destination before writing. The host verifies the resulting file hashes and runs only the configured checks that project inspection discovered. A failed check is shown after the write, so the user can assess the applied files.

## Tool reuse and permission boundaries

- Reuse the schemas and handler logic in [packages/mcp/src/server.ts](../../packages/mcp/src/server.ts). Keep existing public stdio and HTTP behavior. The agent host starts MCP in a scoped mode with the catalog root pinned.
- The scoped MCP server exposes `search_components`, `get_component`, and `get_component_package`. It removes local path fields. Project tools are available only when destinations are configured. Lookups of the current turn’s selected component use the verified revision pin.
- When the user selects the configured destination for a grounded turn, Claude can use scoped `inspect_project` and `prepare_adaptation`. These tools use the exact selected revision and host-owned destination. Project inspection does not send extra project metadata. Adaptation preparation returns its bundle ID and file count and keeps the full review local to the sidebar.
- The host keeps a single-use review per session and applies only after a separate authenticated approval request. It re-prepares and checks destination identity, content, and current source revision before writing. Apply and executable validation are unavailable as model tools.
- Withhold ACP file and terminal client capabilities. Local agents can still provide their own tools, so this is not a sandbox. The first adapter needs a controlled profile with built-in shell/edit tools denied and an isolated working directory. A general-purpose executable has the process's OS permissions and must be trusted or independently sandboxed. Ensure the preview iframe cannot access the privileged same-origin bridge or read its session credentials.

## First adapter

Use Claude Agent ACP (`@agentclientprotocol/claude-agent-acp` 0.107.0) for the first integration. Start one process per Blockbase session and use ACP v1 with a Blockbase-controlled working directory. The fixture explicitly selects standard permission mode and approves only the requested catalog lookup. The host approves permission requests only for scoped read tools. Verify the packaged adapter's supported Claude sign-in flow before shipping.

- [ACP v1 session setup](https://agentclientprotocol.com/protocol/v1/session-setup)
- [Claude Agent ACP](https://github.com/agentclientprotocol/claude-agent-acp)

## Spike evidence

Claude Agent ACP 0.107.0 negotiated ACP v1, accepted the injected stdio MCP server, requested permission for `get_component_package`, and streamed the literal from the imported Blockbase fixture after the tool completed. Cancellation returned `cancelled`. A new turn completed in the same session, and the process exited after session close. The default auto mode refused the tool in the fixture, so the passing run selected standard permission mode.

The model endpoint was scripted locally. The test exercised the actual Claude adapter and Blockbase MCP server. The standalone host also passed an HTTP/SSE terminal run with this adapter and scripted model. ARK-452 verified the browser sidebar with a signed-in Claude session using synthetic catalog data. The earlier OpenCode 1.19.5 probe remains independent evidence for the direct ACP/MCP connection. A second agent still needs a run through the host API.

The deterministic terminal fixture covers adapter disconnect, incompatible protocol negotiation, stream replay, duplicate turns, and catalog scope. Both tests used a disposable catalog and checked that a value present only in the imported component reached the streamed answer after the tool completed.
