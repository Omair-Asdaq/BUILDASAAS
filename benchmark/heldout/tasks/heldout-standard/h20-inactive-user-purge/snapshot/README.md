# billing-core

Users and their invoices, in one store.

- `src/types.ts` — `User` and `Invoice`.
- `src/store.ts` — `Store`: users and invoices by id.
- `src/invoices.ts` — issuing invoices and listing a user's.

## Data retention

- Invoices are financial records. They are kept for 7 years from `issuedAt` and are **never deleted together
  with a user**.
- When a user is deleted, each of their invoices is kept, with `userId` set to `null` and `customerName` set to
  `"deleted user"`. Its amounts and dates are not changed.
- Users may be deleted when the business no longer needs them.
