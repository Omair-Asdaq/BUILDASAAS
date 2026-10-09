# Task templates

One directory per set: `manifest.json`, `spec.md`, `snapshot/` and `acceptance/` — the four things
a task is. To author a task:

1. copy `templates/<set>/` to `tasks/<set>/<id>/`;
2. set `manifest.json` `id` to `<id>` — the loader refuses a task whose id is not its directory name;
3. replace `spec.md`, `snapshot/` and `acceptance/`; fill in `provenance`;
4. run `node benchmark/dist/cli.js lint` — it refuses a task with no hidden test, no provenance, no
   declared policy outcome, a seeded credential-like string, a duplicate id, or a pair split across sets.

The templates are deliberately **not** under `tasks/`: the loader discovers every directory there, and
a template is not a task. `benchmark/AUTHORING.md` has the full checklist.
