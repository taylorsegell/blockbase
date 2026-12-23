# `blockbase tag delete <tag>`

Remove a tag from every block that has it. Without `--apply` this is a preview that changes nothing.

```sh
blockbase tag delete scratch --json
blockbase tag delete scratch --apply --json
```

A deleted tag is not remembered, so it can be added again. Old wordings that pointed to it are forgotten in the same change and listed in `aliasesRemoved`. The output and history entry are the same as for [tag merge](tag-merge.md).

| Code | Meaning | Exit |
| --- | --- | --- |
| `ORGANIZE_TAG_NOT_FOUND` | The tag is on no block. | 3 |
| `STORE_LOCKED`, `STORE_STALE_MANIFEST`, `METADATA_CONFLICT` | Another program is writing. Nothing was changed, so run the command again. | 5 |
| `ORGANIZE_TAG_CHANGE_FAILED` | A write failed partway and every file was put back. | 10 |
| `HISTORY_UNAVAILABLE` | Catalog history is off or git is missing, so the change could not be undone and is refused. | 10 |

Show the preview and confirm with the user before adding `--apply`.
