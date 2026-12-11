---
name: blockbase-capture
description: Use when importing a React component, folder, or pasted code into the Blockbase catalog.
metadata:
  version: 0.3.2
---

# Blockbase capture

Command contracts live at `${CLAUDE_PLUGIN_ROOT}/references/commands/`. When that variable is unset, use `../../references/commands/` from this skill directory.

1. Read `${CLAUDE_PLUGIN_ROOT}/references/commands/import.md`. Preserve source bytes and inspect the source: generic text attachments containing React code are pastes, not components named after the attachment. Use the supplied or unambiguous exported name and a JavaScript/TypeScript entry point. For 21st.dev pastes, follow the reference's paste workflow; otherwise use the documented import options. Never ask for a source URL or license.
2. Review the saved name, entry point, dependencies, and warnings. Assign and verify the category using **Categorize the capture** below.
3. Read `${CLAUDE_PLUGIN_ROOT}/references/commands/catalog-validate.md`, then run `blockbase catalog validate --json` and `blockbase ui status --json`.
4. **Required before reporting completion:** Open each component's actual catalog page in a browser and inspect a screenshot of the rendered preview. Reload if the latest revision is missing. Check layout, sizing, styling, and clipping. Compare with the supplied reference or published demo when available. For interactive components, exercise one safe representative interaction and inspect its visible result. CLI success, catalog validation, and DOM or accessibility checks alone do not verify appearance.
5. Diagnose visual failures and fix them when feasible. If styles are missing or incomplete, follow **Recover missing styles** below. After a fix, recheck the category, rerun catalog validation, reload the catalog page, and repeat the visual and interaction checks.
6. Report the component ID, verified category, preview URL, what you saw, and any repairs. If category or preview verification is incomplete, report the entry as saved with the affected check incomplete and name the blocker. Do not start the server from this skill.

## Categorize the capture

1. Read `${CLAUDE_PLUGIN_ROOT}/references/commands/family-list.md` and run `blockbase family list --json` against the same catalog used for import. Use the names and slugs from `data.families`. Exclude `imported` and choose based on the component's primary UI purpose.
2. If one family is clearly the best existing category, select it automatically. If the fit is uncertain, ask the user to pick from the four best existing options in ranked order, or all options if fewer than four exist. Give a brief reason for each and wait for the choice before assigning. If the list cannot be read or has no eligible families, report categorization as incomplete and explain why.
3. Read `${CLAUDE_PLUGIN_ROOT}/references/commands/inspect.md` and inspect the saved component. If its category differs from the selected slug, read `${CLAUDE_PLUGIN_ROOT}/references/commands/family-set.md` and run `blockbase family set <component-id> --family <slug> --json` in the same catalog. The capture request authorizes assigning an existing family when the fit is clear. Use the user's choice when prompted. Never pass `--create`.
4. Before reporting success, use `blockbase inspect <component-id> --json` to verify `data.manifest.category` exactly matches the selected slug. After a repair that reimports the component, check again and restore the selected family if needed. If assignment or readback fails or the category remains incorrect, report the capture as saved with categorization incomplete.

## Recover missing styles

1. Check the stylesheet imports and supplied CSS against the broken preview. A stylesheet with keyframes but no rules for the component's class selectors can leave the markup functional and visibly unstyled.
2. Find the matching published demo using a supplied link or a focused search by component name and author if known. A source URL is optional. Follow asset links from the published page or listing. For 21st.dev, check the linked demo bundle HTML for inline `<style>` blocks when the standalone stylesheet lacks the rules. Read the bundle as text and recover only CSS that matches the component, including its variables and animations. Do not run the downloaded bundle or guess missing styles.
3. Stage a working copy with the recovered CSS at the path its import resolves to. Keep the original paste and revision intact. Use the documented directory import with the same namespace and slug to save a new revision, and include `--demo` if a demo was supplied. Report which styles came from the publisher and disclose any local preview adjustments. If you cannot verify a matching source for the missing CSS, report the remaining visual issue.

If `import` is unavailable, report that the workflow is unavailable. Do not write catalog files by hand.
