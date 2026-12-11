# `blockbase family set <component> --family <slug>`

Set a component `category` to a family slug from `taxonomy.json`. `--create` adds a missing family. Without `--create`, an unknown family is refused.

```sh
blockbase family set <component-id-or-slug> --family cards --create --name Cards --json
```

Confirm standalone organization changes with the user. During capture, the capture skill governs assignment to an existing family. Pass `--create` only when the user wants a new family.
