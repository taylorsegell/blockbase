# `blockbase inbox add`

Park a paste or a local file or directory in the catalog inbox. Standard parking copies bytes without parsing them.

```sh
blockbase inbox add --path ./Component.tsx --json
cat Component.tsx | blockbase inbox add - --entry-point Component.tsx --json
```

`--path` and stdin (`-`) are mutually exclusive. The item stays out of the catalog until `inbox import`.

A 21st.dev paste can be parked with `--from 21st` and stdin (`-`):

```sh
pbpaste | blockbase inbox add - --from 21st --json
```

The format option records `from: '21st'`. On `IMPORT_PASTE_UNREADABLE`, nothing is parked. See the [source index](../sources/index.md) for format selection.
