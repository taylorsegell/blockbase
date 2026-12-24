# `blockbase tag forget <old>`

Remove one remembered wording, so that the old tag can be used again. Blocks keep the tags they have.

```sh
blockbase tag forget icons --json
```

It returns the `removed` pair and the remaining `aliases`. A wording that is not remembered fails with `ORGANIZE_TAG_NOT_FOUND` (exit 3). A `METADATA_CONFLICT` (exit 5) means that another program is writing, so run the command again.

Confirm with the user before running this command.
