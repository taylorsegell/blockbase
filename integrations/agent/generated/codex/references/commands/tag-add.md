# `blockbase tag add <component> --tag <tag>`

Add one normalized tag to a component manifest, then rebuild the search index.

```sh
blockbase tag add <component-id-or-slug> --tag featured --json
```

A tag that was merged or renamed earlier is stored as the tag that was kept. The result then has `redirected` with `from` and `to`, and a `TAG_REDIRECTED` warning. Tell the user which tag was stored.

`--dry-run` and `--apply` are refused; this command has no preview.

Confirm with the user before running this command.
