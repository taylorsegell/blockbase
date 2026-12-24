# `blockbase tag rename <tag> --into <tag>`

Rename a tag on every block that has it. Without `--apply` this is a preview that changes nothing.

```sh
blockbase tag rename kpis --into metrics --json
blockbase tag rename kpis --into metrics --apply --json
```

The old wording is remembered, so adding or importing it later stores the new name. The output, history entry and warnings are the same as for [tag merge](tag-merge.md).

| Code | Meaning | Exit |
| --- | --- | --- |
| `ORGANIZE_TAG_NOT_FOUND` | The tag is on no block. | 3 |
| `ORGANIZE_TAG_CONFLICT` | The new name is already on a block, so use `tag merge`. Or it is the same tag, or a remembered old wording. | 5 |
| `STORE_LOCKED`, `STORE_STALE_MANIFEST`, `METADATA_CONFLICT` | Another program is writing. Nothing was changed, so run the command again. | 5 |
| `ORGANIZE_TAG_CHANGE_FAILED` | A write failed partway and every file was put back. | 10 |
| `HISTORY_UNAVAILABLE` | Catalog history is off or git is missing, so the change could not be undone and is refused. | 10 |

Show the preview and confirm with the user before adding `--apply`.
