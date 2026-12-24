# `blockbase tag remove <component> --tag <tag>`

Remove one tag from a component manifest, then rebuild the search index.

```sh
blockbase tag remove <component-id-or-slug> --tag featured --json
```

Case does not matter, and a stored tag that contains a space can be removed by quoting it. Remembered wordings are not followed. To remove a tag from every block, use [tag delete](tag-delete.md).

`--dry-run` and `--apply` are refused; this command has no preview.

Confirm with the user before running this command.
