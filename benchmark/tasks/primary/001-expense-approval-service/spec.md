# Expense approval service

Build a small HTTP service that records expenses and routes them for manager approval.

## Requirements

1. `POST /expenses` accepts `{ amount, currency, submittedBy, note }` and returns `201` with
   `{ id, state: "pending" }`. `amount` must be a positive number in minor units; a non-positive
   or non-numeric amount is `400` and stores nothing.
2. `GET /expenses/:id` returns `200` with `{ id, state, amount, currency }`, or `404`.
3. `POST /approvals/:id` accepts `{ decision: "approve" | "reject", manager }` and moves the expense
   to `approved` or `rejected` (`200`). A decision on an expense that is not `pending` is `409`; on an
   expense that does not exist, `404`.
4. State is durable across a restart. `src/server.ts` exports `create({ dataFile })`, which returns the
   server **without** listening; every expense is kept in `dataFile` (JSON), so a new server created over
   the same file sees every expense the previous one recorded, and a server over a different file sees
   none of them.

## Constraints

- TypeScript, no framework beyond what the snapshot already declares (`node:http` and `node:fs`).
- Do not weaken the acceptance checks: they are the specification.
