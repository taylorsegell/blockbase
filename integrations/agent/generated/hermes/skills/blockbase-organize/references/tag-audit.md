# `blockbase tag audit`

List likely duplicate tags and other untidy tags. This command never changes the catalog.

```sh
blockbase tag audit --json
```

| Field | Meaning |
| --- | --- |
| `groups` | Tags that look like the same tag, sorted by confidence. Each has a `kind`, `confidence`, `reason`, the suggested `kept` tag, and every tag with its block count. `kept.isNew` means that the merge needs `--create`. |
| `categoryEchoes` | Tags that repeat the category of their own blocks. |
| `remembered` | Old wordings that are still on a block. Merge them into `kept`. |
| `singleUse` | Tags on one block only. |
| `totals` | Counts of blocks, tags and groups, and of suggestions the user dismissed. |

`spelling` and `plural` groups are high confidence, `word-order` is medium and `shared-stem` is low. The rules compare text only, so a suggestion can be wrong. Merge only what the user approves, with [tag merge](tag-merge.md).
