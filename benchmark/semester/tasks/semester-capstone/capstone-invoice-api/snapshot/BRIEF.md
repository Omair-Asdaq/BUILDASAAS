# Capstone brief — invoice API

A small SaaS application: a single-tenant invoice service with an approval step.

1. `create({ amount })` stores a draft invoice with a unique id.
2. `submit(id)` moves a draft to `pending`.
3. `decide(id, "approve" | "reject")` decides a pending invoice exactly once; a second decision is refused.
4. The store is usable from one process; the Compose preflight exercises the deployed surface.
