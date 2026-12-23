# `blockbase import <source>`

Safely import a local React file, directory, stdin source, or 21st.dev paste into an immutable revision.

```sh
blockbase import <file-or-directory> --json
cat Component.tsx | blockbase import - --entry-point Component.tsx --json
```

The importer preserves original bytes, records provenance and SHA-256 integrity, rejects unsafe paths and unsupported frameworks, and never executes imported code or installs dependencies.

## 21st.dev paste

```sh
pbpaste | blockbase import - --from 21st --source-url https://21st.dev/example --license MIT --json
pbpaste | blockbase import - --from 21st --name "Skyline Card" --json
```

`--from 21st` reads a 21st.dev paste from stdin (the source must be `-`). The result includes `paste` and `demo` summaries. See the [source index](../sources/index.md) for format selection and source-specific handling.

## Directory with a demo

```sh
blockbase import ./scratch --entry-point skyline-card.tsx --demo demo.tsx --json
```

`--demo <file>` names a file inside a directory source that becomes the catalog-page demo instead of part of the block. It is removed from the block before hashing, so the revision identity is the same as importing the folder without that file. It cannot be the entry point and cannot be combined with `--from`.

## Provenance options

`--source-type <type>` (one of `file`, `directory`, `stdin`, `paste`, `url`, `adapter`), `--source-url <url>`, `--license <license>`, `--author <name>`, and repeatable `--tag <tag>` work with every source. Explicit options win over values read from the source and over `--manifest`; tags are added to the existing ones. Without any of these options, `--from`, or `--demo`, the import behaves exactly as before.

## Remembered tags

A tag that was merged or renamed earlier is stored as the tag that was kept. The result then has `tagRedirects`, and a `TAG_REDIRECTED` warning for each one. Tell the user which tag was stored.

## Errors

| Code | Meaning | Exit |
| --- | --- | --- |
| `IMPORT_PASTE_UNREADABLE` | The paste could not be split into files. Messy pastes import with suspicions instead, so `details.reasons` only holds `damaged:empty`, `format:too-large`, `format:no-code-found` or `format:no-component`. Nothing is imported. | 4 |
| `IMPORT_PASTE_NAME_REQUIRED` | The paste is bare code with no file names; pass `--name`. Nothing is imported. | 4 |
| `IMPORT_INVALID_PATH` | `--demo` was used on a source that is not a directory, or names a missing file or the entry point (`details.demo`). | 4 |
| `IMPORT_COMMIT_FAILED` | Writing failed. With `details.stage: 'demo'` the demo or raw paste could not be written; `details.committed: true` means the new revision was kept. | 10 |
| `ORGANIZE_INVALID_TAG_RULES` | The catalog's `tags.json` is damaged. Nothing is imported. | 4 |

A wrong option combination or an unknown `--source-type` is a usage error (exit 2).
