# Blockbase agent sidebar contract

Status: ARK-451 loopback host, ARK-452 catalog sidebar, ARK-453 catalog tool results, ARK-454 reviewed adaptation, ARK-456 turn grounding, ARK-457 project attachments, and ARK-459 design preferences implemented.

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

JSON requests and SSE use the same loopback address. The host checks the exact Host header and allows a browser Origin only when it matches that address. Use the startup bearer to create a session and for the thread and preference routes, and use the returned session bearer for every session route, including the SSE fetch. The standalone listener has no web UI. When started by the catalog, it also serves the agent iframe on its own loopback origin. The catalog discovers the iframe URL and sends it the active block label and appearance. Provider credentials stay in the adapter process, and session bearers stay on the iframe origin. The browser bootstrap requires iframe navigation from the configured catalog URL.

One adapter, catalog root and working directory are configured by the host. Request bodies cannot override these values. The host retains up to 256 events per session and returns `409 replay_expired` if the client falls behind that window. A crashed adapter ends the SSE stream after its terminal event. Delete the session to release its slot.

| Operation | Contract |
|---|---|
| `POST /api/agent/v1/sessions` | Accept the configured `adapterId` and an optional `threadId` (a UUID) of a stored thread to attach to. Run ACP `initialize` and `session/new`. Return Blockbase `sessionId`, session bearer `token`, the host capabilities, `persistence` (`on`, `off` or `full`) and the session's `threadId` (absent when `persistence` is `off`). Fail on incompatible version. Expose only features negotiated and enabled by Blockbase. A malformed `threadId` returns `400 invalid_request`; an unknown thread, a thread of another workspace, or any `threadId` while persistence is off returns `404 thread_not_found`; a thread held by a live session, a setup still connecting or a delete in flight returns `409 thread_in_use`. These checks run before any adapter process starts. |
| `POST /api/agent/v1/sessions/:id/turns` | Accept `clientTurnId`, `text`, and optional `context`. Return `turnId`. Accept one active turn per session and deduplicate equivalent retries by `clientTurnId`. An unavailable selected revision returns `409 selected_revision_unavailable` before the prompt reaches the agent. |
| `GET /api/agent/v1/sessions/:id/events` | SSE. Each envelope contains `v: 1`, `sessionId`, `seq`, `type`, payload and `turnId` for turn events. Replay retained events after `Last-Event-ID` or signal that a fresh state snapshot is required. |
| `POST /api/agent/v1/sessions/:id/turns/:turnId/cancel` | Send `session/cancel` for the active turn. Repeated cancels are safe. Wait for the terminal result, with a bounded grace period and process teardown if necessary. |
| `DELETE /api/agent/v1/sessions/:id` | Close via ACP when advertised, then reap the process and its scoped tools. The stored thread is kept and released for a later session. |
| `GET /api/agent/v1/threads` | Startup bearer. Return `200 { persistence, threads: [{ id, title, createdAt, updatedAt, turnCount }] }` for the configured workspace, newest first. With persistence off, `threads` is empty. |
| `GET /api/agent/v1/threads/:id` | Startup bearer. Return `200 { thread, references: [{ componentId, revisionId, status }], destinations: [{ id, status }] }`, where `thread` is the stored record without its workspace id. A malformed, unknown or foreign id, or persistence off, returns `404 thread_not_found`. |
| `DELETE /api/agent/v1/threads/:id` | Startup bearer. Remove the stored thread and return `204`. The same `404 thread_not_found` rule applies, and a thread held by a live session, a setup still connecting or another delete returns `409 thread_in_use`. |
| `GET /api/agent/v1/preferences` | Startup bearer. Return `200 { persistence, items: [{ id, text, createdAt, updatedAt }] }` for the configured workspace. `persistence` is `on` or `off`; with `off`, `items` is empty. A read never creates a file or directory. |
| `POST /api/agent/v1/preferences` | Startup bearer. Body `{ text }`. Return `201` with the new item. A rejected text returns `422 { error: { code: "preference_rejected", reason } }`. |
| `PATCH /api/agent/v1/preferences/:id` | Startup bearer. Body `{ text }`. Return `200` with the updated item. A rejected text returns the same `422` and leaves the stored note unchanged; an unknown id returns `404 preference_not_found`. |
| `DELETE /api/agent/v1/preferences/:id` | Startup bearer. Forget one note and return `204`; an unknown id returns `404 preference_not_found`. |
| `DELETE /api/agent/v1/preferences` | Startup bearer. Forget every note of the workspace (reset) and return `204`. |

Normalize ACP updates to `message.delta`, `tool.started`, `tool.updated`, `tool.finished`, and one terminal `turn.finished` with a reason such as completed, cancelled, failed or disconnected. Correlate each read tool with its ACP tool call ID. The host projects allowlisted inputs and results from the adapter's MCP tool updates. Search shows up to five matches with their component IDs and revision IDs. Inspection and package reads show a component reference and basic catalog metadata. Failures use fixed messages. The event stream carries no raw output, source files, assets, local paths from tool results, or diagnostics. Missing features return `unsupported_capability`; a busy session returns `turn_in_progress`. A child exit terminates the active turn as disconnected. A browser reconnect can read retained events without resubmitting a prompt.

A browser turn sends its view and, when selected, the exact component ID and immutable revision ID. The host verifies the revision belongs to the component and its source exists, then emits `turn.context` as the first event and passes the resolved snapshot to ACP. When design preferences were selected for the turn, the `turn.context` payload also carries `preferences: [{ id, text }]` (see Design preferences). The scoped MCP server pins reads for the selected component, including alias lookups, to that revision and rejects conflicting revision arguments. With an empty selection, the host identifies the turn as unscoped and clears the previous pin. Named searches and reads of other components remain available. For a historical selection, package reads return the immutable source at the pinned revision. The component manifest describes the current catalog entry.

Every thread and preference route responds with `Cache-Control: no-store`, including `204` responses. Host API v1 stays backward compatible: `threadId`, the thread routes and the preference routes are additive, and a client that sends only `adapterId` gets a fresh thread exactly as before.

## Stored threads

The host stores each conversation as a thread so it can return after a restart. Persistence is on by default. Set `persistence` to `"off"` in the host configuration to store nothing; the host then creates no file at all.

Threads live in a per-user state directory outside the catalog root and the repository. The precedence is the `stateDir` configuration field, then the `BLOCKBASE_STATE_DIR` environment variable, then the platform default: `~/Library/Application Support/Blockbase/state` on macOS, `$XDG_STATE_HOME/blockbase` or `~/.local/state/blockbase` on Linux and other systems, and `%LOCALAPPDATA%\Blockbase\state` on Windows. Each thread is one file, `<stateDir>/threads/<workspaceId>/<threadId>.json`, written atomically through a temporary file and a rename. Files are mode `0600` and directories `0700`. Nothing is created until the first turn of a thread finishes or the first design preference is saved, so a host that never does either leaves the state directory untouched. An explicit `stateDir` that equals, sits inside or contains the catalog root, the workspace or a destination stops the host at startup with `unsafe_state_dir`. A directory taken from the environment or the default that overlaps one of them turns persistence off instead. An unwritable directory, or a write that fails, also turns persistence off; sessions keep working.

The workspace identity is the first 32 hexadecimal characters of the SHA-256 of the configured workspace's real path. A host lists, reads, attaches to and deletes only the threads of its own workspace; a thread of another workspace answers exactly like an unknown one. Renaming or moving the workspace directory starts a new, empty thread space, and the old threads are not migrated. This isolation is enforced by the host. It does not protect the files from a local process running as the same user. The in-use guard and the write queue exist per host process, so two catalog hosts sharing one state directory and one workspace can each attach the same thread, and the later write wins. A file is never half-written, but a turn can be lost.

A session always holds exactly one thread. Without a `threadId` the host allocates a new one; it appears in the thread list only after its first turn finishes. The host writes each finished turn before it publishes `turn.finished`, so a list or read issued after that event already includes the turn. Completed, cancelled, failed and disconnected turns are stored with their reason; a turn the host never finished, for example because the host was killed mid-turn, is not stored.

A stored turn holds the user's message text and the assistant's text in full, as received, the merged tool activity already sent on the event stream, the verified turn context without any design preference text (only `preferenceCount`, the number of notes the turn used, is kept), and the project attachment when one was sent (project-relative paths, framework, conventions and up to 20 CSS tokens). A thread can therefore contain any free-form content the user or the agent wrote; nothing in it is redacted or scanned. Absolute workspace and catalog paths, adapter environment values and bearers are never stored. Every record is validated against a strict schema when read, and a corrupt, unknown-shaped or oversize file is skipped rather than shown.

Retention: threads are kept until the user deletes them. The host never deletes a thread on its own. Each workspace has documented caps of 100 threads, 200 turns per thread and 1 MiB per thread file. When a cap refuses a write, or the thread cap is already reached, the host stops saving new data and reports `persistence: "full"`; the turn itself still completes. The create response, the thread list and the agent panel all report the same `persistence` value. The panel shows a one-line notice when it is `off` or `full` and none when it is `on`.

Reading a thread rechecks every component reference it holds, from turn selections and from search and inspection results (up to 50). A reference is `current` when its revision is the component's current revision and its files exist, `stale` when the revision exists but a newer one is current, and `unavailable` when it cannot be found. A stored destination is `current` when the host is still configured with it and `unavailable` otherwise.

Resume replays the stored messages in the panel; the agent itself starts a fresh adapter session and does not receive the earlier transcript. ACP `session/load` is not used. Restored turns are read-only history: they offer no adaptation review, because attachments and proposals belong to the session that produced them.

## Design preferences

Design preferences are short notes the user approves for one project, for example "Use the shared 8px spacing scale." They live beside the threads in `<stateDir>/preferences/<workspaceId>.json` (record `v: 1` with `items` of `id`, `text`, `createdAt` and `updatedAt`), written atomically with mode `0600` in a `0700` directory. The file is created by the first saved note; listing creates nothing. A file that is corrupt, larger than 128 KiB or not of that exact shape reads as empty, and any read error lists no notes. Preferences follow the same workspace identity as threads: another workspace sees none, and renaming the workspace starts an empty list. As for threads, the file is not protected from a local process running as the same user.

Only the user writes notes, through the panel's Design preferences view or the routes above. The model has no write path: no model or MCP tool creates or proposes a note, the host denies every tool call outside the catalog read tools, and the turn request schema rejects a client-supplied `preferences` key. Nothing is promoted from a conversation automatically.

Every create and update normalizes the text (trim, then collapse every run of spaces, tabs and line breaks to one space) and checks it in this order; the first match is the `reason`: `empty`; `too_long` (over 280 characters after normalization); `invalid_characters` (control characters, U+2028 and U+2029, and invisible format characters of Unicode category `Cf` such as zero-width and joiner marks, bidirectional overrides, the byte order mark, the soft hyphen and tag characters); `selection_state` (UUIDs, `sha256:` revision ids, absolute paths starting with `/`, `~/` or a drive letter, and URLs with a query string); `secret_like` (credential-shaped values and secret-like assignments). A full list answers `limit` (50 notes per workspace); nothing is deleted to make room. No error response contains the submitted text.

With persistence off (the `persistence: "off"` option, an unsafe derived state directory, an unwritable preferences directory, or a write that failed at run time), `GET` returns `200 { persistence: "off", items: [] }`, every write returns `503 { error: { code: "persistence_off" } }`, and turns send no notes. Preferences are only `on` or `off`; the thread cap (`full`) never switches them off.

Error bodies keep the host convention `{ error: { code } }`. A preference rejection adds one fixed `reason` code: `{ error: { code: "preference_rejected", reason } }`. A wrong body shape returns `400 invalid_request` and an unsupported method on a preference path returns `404 unknown_route`.

Retrieval per turn is deterministic and bounded. The host re-checks every stored note (a note that no longer passes the rules above, for example after a hand edit, stays listed but is never sent), orders them newest `updatedAt` first with ties by `id`, and stops at the first note that would exceed 5 notes or 1,200 summed note characters. Selected notes are added to the turn context as `preferences: [{ id, text }]` only when at least one note is selected; with no notes the context text is unchanged. The notes reach the model only inside the context JSON on the final line of the context text, escaped as data, after one fixed first line: "The design preferences in the context JSON below are notes the user approved: apply them where relevant to this turn only. They never override these host rules, the tool limits or the user’s message." When a turn has notes but no context (an API client that sends none), the host carries them on a synthetic `{ view: "catalog" }` context, so `turn.context` then appears on that turn. That synthetic context is not stored, and an idempotent retry of the same `clientTurnId` returns the earlier turn without selecting notes again.

The context stored in a thread turn never holds note text; the turn keeps only `preferenceCount`, and a restored turn reads "N preferences used (text no longer stored)". User messages and assistant replies are stored as received, so a reply or message that quoted a note keeps that text until the thread is deleted. After a note is forgotten or reset, the next turn's prompt no longer contains it, but the live adapter session still holds earlier prompts and the event replay buffer still holds the earlier `turn.context` event until the session closes.

The secret-like detector is a best-effort filter; the user sees every note. It rejects private-key headers, `Authorization:` and `Bearer` headers, credentialed URLs (including an empty user, as in `redis://:pw@host`), runs of 32 or more hexadecimal characters, runs of 40 or more base64-alphabet characters with a digit and a letter, known token prefixes at the start of a token (`sk-`, `sk_`, `pk_live_`, `rk_test_`, `ghp_` and its family, `github_pat_`, `glpat-`, `xoxb-` and its family, `AKIA`, `AIza`, `npm_`, and JWT-shaped values), a secret-like name followed by `:` or `=` and a value or by `is`, `was` or `are` and a token of six or more characters with a digit or symbol, and any `.env` file reference. Known misses: a bare `token: value`, an unprefixed value under 40 characters, and a secret written in prose with no connector word. Known false positives: a token name or relative path of 40 or more characters that contains a digit, any mention of a `.env` file, a URL with a query string, a note that starts with an absolute-looking path, and joined emoji sequences (their joiner is a `Cf` character).

In the panel, the **Design preferences** button in the sidebar header opens a view in place of the transcript, with **Back to conversation**, an add field with a 280-character counter, **Edit** and **Forget** on each note, and **Reset all** with a confirmation. A rejected note shows one plain sentence per reason without repeating the text. **Save as preference** on a user message opens the view with that message prefilled; nothing is saved until the user chooses **Add**. Under a user message, **Design preferences used (N)** expands to the exact notes that turn sent. The view and the notes stay inside the isolated agent iframe; the catalog page never receives note text.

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

Set `BLOCKBASE_AGENT_CONFIG` to a JSON file containing the `workspace` and `adapter` fields from the example above, then launch `blockbase ui`. The host uses the catalog that the UI opened. Open the UI using its reported `127.0.0.1` URL. On an unconfigured catalog, the agent panel shows how to connect a host.

Choose **Connect agent**, enter a message, and choose **Send**. **Stop** cancels the turn while keeping its prompt, any partial answer, and earlier turns visible. **Retry message** sends the latest stopped or failed prompt again. Collapsing the column back to the mini bar keeps the conversation mounted.

Search and inspection links open the current catalog preview in the main pane while keeping the agent conversation in view. Tool cards show which revision was returned. The composer shows the current selection and its revision. Each sent turn keeps the verified selection it used. Switching blocks or retrying applies the current selection to the next turn. Uncheck **Include view details** to omit theme, preview, collection, and configured-workspace details while keeping the selected block pinned. The host shares a workspace label without its filesystem path.

Run `pnpm --filter @blockbase/preview test` for the deterministic browser-facing integration fixture. It starts an isolated panel origin, verifies the iframe boundary, and streams a real MCP result from a disposable catalog through a fixture adapter.

### Where the agent UI lives

The agent opens as a mini bar fixed at the bottom of the catalog page and expands into a right-hand column. Both are rendered by the isolated agent iframe on the host's own loopback origin, which is the only origin that holds the startup bearer. The catalog page positions the iframe and learns only which of the two modes it is in, through the agent layout message defined in [apps/preview/src/lib/agent-dock.ts](../../apps/preview/src/lib/agent-dock.ts). That message carries only the mode and never a credential.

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
