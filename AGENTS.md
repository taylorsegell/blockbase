# AGENTS.md

Blockbase is a local catalog and adaptation engine for UI components. See [README.md](README.md) for what it does and how users install it.

If `AGENTS.local.md` exists, read it too. It holds per-developer instructions that are not part of this repository.

## Layout

- `packages/contracts`, `packages/core`, `packages/mcp`, `packages/cli`: the published `@blockbase/*` packages
- `apps/preview`: the catalog page (`blockbase ui`)
- `integrations/agent`: agent skills, plugin, and provider packages, generated from one source spec
- `docs/`: architecture, deployment, and release notes

## Commands

Node 24+ and pnpm 12 (pinned in `packageManager`).

```sh
pnpm install
pnpm build
pnpm test
pnpm typecheck
pnpm run drift:check   # generated agent packages match their source spec
```

## Ground rules

- If a doc and the code disagree, the code is right.
- Run `git status` fresh before acting; this repository is worked by several agent tools.
- For every Blockbase capture, open the imported component in the catalog browser and verify that it renders before reporting completion. Check a representative interaction when safe. CLI success and catalog validation are storage checks. If browser verification is blocked or fails, report the capture as incomplete and explain what blocked it.
- Never commit files that only an agent needs (local instructions, plans, scratch notes). Commit only what the project itself depends on.
