# Blockbase for VS Code

Browse your local [Blockbase](https://github.com/taylorsegell/blockbase) component catalog from the editor. The extension lists your catalog in the activity bar, opens the catalog page in an editor panel, and adds a block to the open project through the Blockbase CLI.

![The Blockbase catalog page](https://raw.githubusercontent.com/taylorsegell/blockbase/main/apps/vscode/media/screenshots/catalog-page.png)

## Requirements

- The Blockbase CLI on your `PATH`: `npm install -g @blockbase/cli`. If the extension cannot find it, the Catalog view shows the install command and a Refresh link.
- The Blockbase catalog service, which serves the catalog page on a local port. Install it with `blockbase ui service install`, or use the commands below from the editor.

## Commands

Run these from the Command Palette:

- **Blockbase: Open Catalog** opens the catalog page in an editor panel.
- **Blockbase: Refresh** reloads the Catalog view.
- **Blockbase: Search Catalog** filters the Catalog view.
- **Blockbase: Clear Search** clears the filter. It appears only while a search is active.
- **Blockbase: Add to Project…** plans adding a block to the open project folder, shows the plan, and writes files only after you confirm.
- **Blockbase: Install Catalog Service** installs the catalog service so the page runs at login.
- **Blockbase: Run Catalog Page for This Session** runs the catalog page until the editor closes, without installing a service.
- **Blockbase: Restart Catalog Service** restarts an installed service that is not answering.

On each block in the Catalog view, **Copy Handoff** copies the agent handoff for that block. It is an inline and right-click action and does not appear in the Command Palette.

## Settings

- `blockbase.port`: the port of the local catalog page. The default `0` uses the port of the installed service, then `47821`.

## Troubleshooting

- **"The catalog page isn't running"**: the panel offers Install service and Run for this session when no service is installed, and Restart when the service is installed but not answering. The same actions are available as the commands above.
- **"Can't reach Blockbase"**: check that `blockbase.port` matches the port your catalog page uses, then choose Check again.
- **The Catalog view says the CLI was not found**: install `@blockbase/cli` globally, then run **Blockbase: Refresh**.

## Privacy

The extension runs locally. It talks to the Blockbase CLI on your machine and to the catalog page on the loopback address `127.0.0.1`, and it sends no telemetry.

## More

Source, issues and the full Blockbase documentation: [github.com/taylorsegell/blockbase](https://github.com/taylorsegell/blockbase).
