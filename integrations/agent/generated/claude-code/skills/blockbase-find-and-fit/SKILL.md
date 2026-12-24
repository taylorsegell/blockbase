---
name: blockbase-find-and-fit
description: This skill should be used when the user asks to "find a component for this project", "adapt this block", "add this Blockbase component to my app", or "fit this component to the destination". It searches the catalog and prepares a destination handoff through the blockbase CLI.
metadata:
  version: 0.4.0
---

# Blockbase find and fit

When invoked directly by the main assistant, delegate once to `blockbase-fit-agent` if available and allowed. Pass this skill path, original request, relevant inputs and approvals. Inside the specialist or without delegation, follow the steps below yourself.

Locate a catalog component and hand it to a destination project. Do not invent a component.

Resolve relative paths from the installed skill directory (follow symlinks). Command references in `../../references/commands/` define the CLI syntax.

1. Load `../../references/commands/project-inspect.md` and call `blockbase project inspect --cwd <path> --json` for the destination context this handoff needs.
2. Load `../../references/commands/search.md` and call `blockbase search <query> --project <path> --json`. Compare candidates with the project. For search only, return recommendations and stop. Ask the user when the result is ambiguous.
3. Load `../../references/commands/adapt.md` and call `blockbase adapt <component-id> --project <path> --json`. Show the staged files, dependency changes and compatibility issues. Leave the destination untouched.
4. Only after the user approves the proposed files for this destination and the proposal still matches, load `../../references/commands/add.md` and call `blockbase add <component-id> --project <path> --apply --json`.
5. Load `../../references/commands/validate.md`, run the checks the adaptation manifest declares, and report the residuals.

If a required operation is absent from the installed registry, report the handoff as unavailable. Report the CLI JSON. Do not write a second importer.
