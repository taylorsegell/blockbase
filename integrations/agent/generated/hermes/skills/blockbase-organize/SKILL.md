---
name: blockbase-organize
description: This skill should be used when the user asks to "tag this component", "remove a tag", "tidy tags", "clean up the tags", "merge tags", "rename a tag everywhere", "find duplicate tags", "create a collection", "add this to favorites", "reorder a collection", "set the family", "change the category", "list catalog organization", or "migrate the legacy catalog", "undo that change", "roll back the catalog", "restore this component", or "show catalog history".
metadata:
  version: 0.4.0
---

# Blockbase organize

Handle organization directly. For a read-only request, report the matching list or history and stop. Propose changes before applying them.

Open each reference named below with `skill_view`, for example `skill_view(name="blockbase:blockbase-organize", file_path="references/<file>.md")`. References define the CLI syntax. Run `blockbase` commands in the terminal. If `blockbase` is missing, load `blockbase:blockbase` and follow **Finding the CLI**.

Treat family as the manifest `category`. Leave an unknown family unchanged until the user agrees to create it. Include `--create` only for that agreement. Refuse `collection delete` for `favorites`.

1. Load the matching contract before the call: `tag-add.md`, `tag-remove.md`, `tag-list.md`, `tag-merge.md`, `tag-rename.md`, `tag-delete.md`, `tag-audit.md`, `tag-aliases.md`, `tag-forget.md`, `collection-create.md`, `collection-add.md`, `collection-remove.md`, `collection-reorder.md`, `collection-delete.md`, `collection-list.md`, `family-set.md`, `family-list.md`, or `catalog-migrate.md` under `references/`.
2. Read the current tags, collections, or families with the list command before proposing a change.
3. Show the exact command for the requested target. Run it only after the user confirms.
4. Report the JSON result. Do not rename a slug, rewrite source, or edit `component.json` directly.

## Tidying tags

Use this for a request to tidy, merge or clean up tags across the catalog. Load `tag-audit.md`, `tag-list.md` and `tag-merge.md` first, and `tag-rename.md` or `tag-delete.md` when a row needs one.

1. Run `blockbase tag audit --json` and `blockbase tag list --json`. Both only read. If `tag audit` is refused as an unknown command, stop and tell the user that the installed `blockbase` needs updating.
2. Look for tags that mean the same thing but share no words, which the audit cannot find. Add them as your own suggestions and label them "my judgment".
3. Present one numbered list, grouped by confidence, with your own suggestions last. Give each row the tags to merge, the tag to keep, the block count of every tag, and the reason. List category echoes and single-use tags separately, and propose deleting one only when it adds nothing.
4. Stop and wait for the user's answer. The request to tidy tags does not approve any row, so change nothing yet.
5. Accept approval of the whole list, struck rows, or a different tag to keep. When a row changed, run its command without `--apply` and show the new preview. Wait for approval if the preview shows something the user has not seen, such as a warning.
6. Before the first `--apply`, run `blockbase history list --limit 1 --json` and note the `commit` of that entry as the starting point. Apply only the approved rows, one `--apply` command per row. Never list the kept tag among the tags to merge. Add `--create` only when no block has the kept tag yet.
7. Stop at the first failure and report it, along with the rows already applied and the rows left.
8. Report what changed, with the block count for each row, and pass on every warning. After a `HISTORY_NOT_RECORDED` warning, say that one undo may not reverse exactly that row.
9. Say how to undo it: `blockbase history undo --to <commit> --json`, where `<commit>` is the starting point from step 6. Do not count steps, because a change made outside Blockbase between two rows gets an entry of its own. Explain that it rolls back the whole catalog, so it also reverses any other change recorded since the starting point.

## Rolling back

Every catalog change (import, inbox, tags, collections, families) is one commit in the catalog's own history. When a change was wrong, roll it back with the CLI instead of editing files or running `git` in the catalog.

1. Load `history-list.md`, `history-undo.md`, or `history-restore.md`.
2. Run `blockbase history list [component] --json` and show the user the entries you would undo or restore to.
3. For the last change or the last few, propose `blockbase history undo [--steps <n>] --json`. For one component, propose `blockbase history restore <component> --to <commit> --json`.
4. Run it only after the user confirms, then report the JSON result. A rollback is itself undoable.

If the operation is absent from the installed registry, report it as unavailable.
