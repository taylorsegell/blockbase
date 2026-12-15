---
name: blockbase-find-and-fit
description: This skill should be used when the user asks to "find a component for this project", "adapt this block", "add this Blockbase component to my app", or "fit this component to the destination". It searches the catalog and prepares a destination handoff through the blockbase CLI.
metadata:
  version: 0.3.2
---

# Blockbase find and fit

Locate a catalog component and hand it to a destination project. Do not invent a component.

Open each reference named below with `skill_view`, for example `skill_view(name="blockbase:blockbase-find-and-fit", file_path="references/<file>.md")`. References define the CLI syntax. Run `blockbase` commands in the terminal. If `blockbase` is missing, load `blockbase:blockbase` and follow **Finding the CLI**.

1. Load `references/project-inspect.md` and call `blockbase project inspect --cwd <path> --json` for the destination context this handoff needs.
2. Load `references/search.md` and call `blockbase search <query> --project <path> --json`. Compare candidates with the project. For search only, return recommendations and stop. Ask the user when the result is ambiguous.
3. Load `references/adapt.md` and call `blockbase adapt <component-id> --project <path> --json`. Show the staged files, dependency changes and compatibility issues. Leave the destination untouched.
4. Only after the user approves the proposed files for this destination and the proposal still matches, load `references/add.md` and call `blockbase add <component-id> --project <path> --apply --json`.
5. Load `references/validate.md`, run the checks the adaptation manifest declares, and report the residuals.

If a required operation is absent from the installed registry, report the handoff as unavailable. Report the CLI JSON. Do not write a second importer.
