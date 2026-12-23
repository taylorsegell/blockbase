# `blockbase inbox import <id>`

Import a parked item with the catalog importer, then discard the inbox item when the import succeeds.

```sh
blockbase inbox import <id> --namespace local --slug example --json
```

Provenance options work here as they do on `import`: `--source-type <type>`, `--source-url <url>`, `--license <license>`, `--author <name>`, and repeatable `--tag <tag>`.

```sh
blockbase inbox import <id> --source-url https://21st.dev/example --license MIT --tag hero --json
```

A tag that was merged or renamed earlier is stored as the tag that was kept. The result then has `tagRedirects`, and a `TAG_REDIRECTED` warning for each one. Tell the user which tag was stored. When `tags.json` in the catalog is damaged, the import fails with `ORGANIZE_INVALID_TAG_RULES` and the item stays parked.

The CLI uses the parked format automatically. Do not pass `--from` here. Optional overrides include `--name`, `--namespace`, `--slug` and `--entry-point`. On `IMPORT_PASTE_NAME_REQUIRED`, the item stays parked until a successful import with `--name`. See the [source index](../sources/index.md) for handling the recorded format.

Confirm the exact command with the user before running it.
