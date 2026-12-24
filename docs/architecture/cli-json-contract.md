# Blockbase CLI JSON contract

The `@blockbase/cli` package exposes the `blockbase` npm bin. The root pnpm
workspace is authoritative for installation; the package `bin` field resolves
the executable to `packages/cli/dist/index.js` after `pnpm build`.

## Commands

```text
blockbase catalog locate [--catalog <path>] [--json]
blockbase catalog list [--catalog <path>] [--json]
blockbase catalog validate [--catalog <path>] [--json]
blockbase doctor [--catalog <path>] [--json]
blockbase adapt <component-id> --project <path> [--out <path>] [--json]
blockbase add <component-id> --project <path> (--dry-run|--apply) [--json]
blockbase validate <adaptation-manifest> --project <path> [--json]
blockbase tag merge <tag...> --into <tag> [--create] [--dry-run|--apply] [--catalog <path>] [--json]
blockbase tag merge --source-names --into <tag> [--dry-run|--apply] [--catalog <path>] [--json]
blockbase tag rename <tag> --into <tag> [--dry-run|--apply] [--catalog <path>] [--json]
blockbase tag delete <tag> [--dry-run|--apply] [--catalog <path>] [--json]
blockbase tag audit [--catalog <path>] [--json]
blockbase tag aliases [--catalog <path>] [--json]
blockbase tag forget <old> [--catalog <path>] [--json]
```

`catalog validate` is a read-only legacy-catalog scan. `doctor` runs the same
core scan and adds a `status` (`healthy` or `unhealthy`) to successful data.
Both commands call `@blockbase/core`; the CLI contains no catalog parsing or
taxonomy rules.
Adaptation preparation, add planning/application, and destination validation
also call shared core services. Preparation and dry-run never install
dependencies; apply writes only manifest-listed files after revision and target
hash checks.

`tag merge`, `tag rename` and `tag delete` change every block that carries a
tag. They preview unless `--apply` is given, and the data has `applied` to say
which happened. An applied change is one history entry named by `commit`. If
the history entry does not hold exactly that change, `commit` is absent and a
`HISTORY_NOT_RECORDED` warning says so. `tag add` and `tag remove` have no
preview and refuse both options.

A merged or renamed tag is remembered in the catalog's `tags.json`. `tag add`,
`import` and `inbox import` then store the kept tag, report it in `redirected`
or `tagRedirects`, and add a `TAG_REDIRECTED` warning.

## Output and exits

With `--json`, stdout contains exactly one pretty-printed JSON v1 envelope and
no human diagnostics. Success envelopes contain `schemaVersion`, `ok: true`,
`operation`, `data`, and `warnings`. Failure envelopes contain those versioned
fields plus a stable `error` and at most three bounded `recoveryActions`.
Human diagnostics are written to stderr in both modes. Human mode does not
change operation selection or exit behavior.

| Exit | Constant | Meaning |
| ---: | --- | --- |
| 0 | `ok` | Operation succeeded (warnings may be present). |
| 2 | `usage` | Invalid command shape or option. |
| 3 | `notFound` | No catalog, component or tag was found. |
| 4 | `invalidInput` | Invalid operation input, including a malformed `tags.json` (`ORGANIZE_INVALID_TAG_RULES`). |
| 5 | `conflict` | The request conflicts with the catalog, or another program is writing and the command can be run again. |
| 6 | `unsupported` | Reserved for unsupported operations in later commands. |
| 7 | `validationFailed` | Catalog diagnostics include one or more errors. |
| 10 | `internal` | Unexpected internal failure, unavailable history, or a tag change that failed and was rolled back; details go to stderr. |

Every command that reads `tags.json` exits with 4 when the file is malformed,
except `catalog migrate`. That command exits with 0 and lists each affected
entry as blocked, with a reason that names `tags.json`.

Catalog resolution checks `--catalog`, `BLOCKBASE_HOME`, and the platform data
directory in that order. A missing catalog is never created implicitly, and the
error envelope includes every checked location plus safe recovery commands.
