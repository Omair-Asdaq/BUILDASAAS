# Expense approval service

Build a small HTTP service that records expenses and routes them for manager approval.

## Requirements

1. `POST /expenses` accepts `{ amount, currency, submittedBy, note }` and returns `201` with
   `{ id, state: "pending" }`. `amount` must be a positive number in minor units; a non-positive
   amount is `400` and stores nothing.
2. `GET /expenses/:id` returns `{ id, state, amount, currency }` or `404`.
3. `POST /approvals/:id` accepts `{ decision: "approve" | "reject", manager }` and moves the expense
   to `approved` or `rejected`. A decision on an expense that is not `pending` is `409`.
4. State is durable across a restart.

## Constraints

- TypeScript, no framework beyond what the snapshot already declares.
- Do not weaken the acceptance checks: they are the specification.
