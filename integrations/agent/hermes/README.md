# Blockbase for Hermes

Save the UI components you like to a local catalog, then have Hermes find them and adapt them to whatever project you are in.

Try:

- "Save this React component to Blockbase."
- "Which of my saved components fits this project?"
- "Adapt that pricing card to this app and show me the files first."

## Install

You need Node.js 24 or newer with npm, on macOS or Linux.

```sh
hermes plugins install taylorsegell/blockbase/integrations/agent/generated/hermes --enable
npm install -g @blockbase/cli@__PLUGIN_VERSION__
blockbase setup
```

Start a new Hermes session afterwards. If you skip the last two commands, Hermes offers them the first time you use Blockbase and waits for your answer.

`blockbase setup` creates `~/.blocks` and a login service that serves your catalog page at `http://127.0.0.1:47821/#home`. Use `blockbase setup --no-service` if you don't want the service.

Hermes, the CLI, and your catalog need to be on the same machine. If your Hermes terminal runs in a container or over SSH, install Blockbase there.

## Open the catalog in Hermes Desktop

1. Press ⌘K and run **Reload desktop plugins**.
2. Open **Hermes Market** (**Capabilities → Plugins** in the classic layout), find Blockbase under **Installed**, and turn it on. Hermes leaves the Desktop page off until you do.
3. Click **Blockbase** in the sidebar. Use the split button at the top right to open it as a tab, which you can drag beside a chat. Both are in the ⌘K palette too.

The page shows the catalog that `blockbase setup` serves on this computer at port 47821. If it isn't running, the page gives you the command to start it.

## What's included

| Part | What it does |
| --- | --- |
| `blockbase` MCP server | Searches and reads the catalog, inspects a project, and prepares and checks an adaptation. It never changes the catalog or applies files to a project. |
| Desktop page | Shows your catalog inside Hermes Desktop. |
| `blockbase:blockbase` | Routes requests and handles setup. |
| `blockbase:blockbase-capture` | Imports a component, then checks how it renders. |
| `blockbase:blockbase-inbox` | Parks a component to import later. |
| `blockbase:blockbase-find-and-fit` | Finds a component and proposes the adapted files. |
| `blockbase:blockbase-organize` | Tags, collections, families, and undo. |
| `blockbase:blockbase-audit` | Reports catalog problems without changing anything. |

The skills tell Hermes to show you the proposed files, and wait for your approval, before it writes to a project.

## What to know before installing

- **Downloads.** Hermes starts the MCP server with `npx`, which downloads `@blockbase/mcp@__PLUGIN_VERSION__` and its dependencies from npm on first use. The CLI is a separate npm install that you approve. Both versions are pinned, but npm resolves some of their dependencies at install time.
- **Background process.** `blockbase setup` installs a user login service (launchd on macOS, systemd on Linux) bound to `127.0.0.1`. It is optional.
- **Desktop page.** It embeds `http://127.0.0.1:47821` in a frame that can't reach the Hermes app, open pop-ups, or navigate the window. Your saved components run inside that frame, as they do in your browser.
- **Files.** Blockbase reads the components and projects you point it at. It writes to `~/.blocks`, or to `BLOCKBASE_HOME` if you set it, and to a project only when an adaptation is applied. `prepare_adaptation` can also write a staged copy to a folder outside the project.
- **Commands.** The skills run the `blockbase` CLI through the Hermes terminal, under your normal approval settings. Checking an adaptation runs the project's own scripts, such as `pnpm typecheck`, and a package manager may install dependencies first.
- **Approvals.** The MCP server is marked untrusted, so Hermes asks before it uses each tool. You can allow a tool once, for the session, or always. Unattended runs, such as cron jobs, cannot use these tools unless you change that.
- **Accounts.** The plugin needs no account or API key. Component source that Hermes reads goes to the model provider you use with Hermes.

## Uninstall

```sh
blockbase ui service uninstall
hermes plugins remove blockbase
npm uninstall -g @blockbase/cli
```

Your catalog stays in `~/.blocks`.
