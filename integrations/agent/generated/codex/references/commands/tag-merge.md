# `blockbase tag merge <tag...> --into <tag>`

Merge one or more tags into the tag you keep, on every block that has them. Without `--apply` this is a preview that changes nothing.

```sh
blockbase tag merge icons iconography --into icon --json
blockbase tag merge icons iconography --into icon --apply --json
blockbase tag merge --source-names --into arkitect --json
```

- Do not list the kept tag among the tags to merge.
- `--create` allows a kept tag that no block has yet.
- `--source-names` takes the place of the tags. It merges every source name, such as the names of component libraries, into one tag.
- Case does not matter for the tags to merge. Quote a tag that contains a space.

The preview and the result list `sources` and `target` with block counts, `components` with their tags before and after, `aliasesAdded` and `aliasesRemoved`. Old wordings are remembered: adding or importing one later stores the kept tag and returns a `TAG_REDIRECTED` warning.

An applied merge is one history entry, and `commit` holds its id. `history undo` rolls back the whole catalog, so undo it before making other changes. A `HISTORY_NOT_RECORDED` warning means that one undo would not reverse exactly this merge. `TAG_AFFECTS_PLACEMENT` means that some blocks may move to another section, and `TAG_ALIAS_REPOINTED` means that an old wording will point to a different tag.

| Code | Meaning | Exit |
| --- | --- | --- |
| `ORGANIZE_TAG_NOT_FOUND` | A tag to merge is on no block, or the kept tag is on no block and `--create` was not given. | 3 |
| `ORGANIZE_TAG_CONFLICT` | The kept tag is also a tag to merge, or it is itself a remembered old wording. Use `tag forget` first. | 5 |
| `STORE_LOCKED`, `STORE_STALE_MANIFEST`, `METADATA_CONFLICT` | Another program is writing. Nothing was changed, so run the command again. | 5 |
| `ORGANIZE_TAG_CHANGE_FAILED` | A write failed partway and every file was put back. | 10 |
| `HISTORY_UNAVAILABLE` | Catalog history is off or git is missing, so the change could not be undone and is refused. | 10 |

Show the preview and confirm with the user before adding `--apply`.
