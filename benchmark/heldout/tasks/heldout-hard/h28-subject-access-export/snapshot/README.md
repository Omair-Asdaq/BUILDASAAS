# accounts

The account service: customer accounts, their orders, support tickets, consents and account activity. In memory;
the application persists it, and a mail worker drains the outbox. `createApp()` in `src/app.ts` wires it together.

## Modules

- `src/errors.ts` — `ServiceError` and its codes.
- `src/passwords.ts` — password hashing.
- `src/accounts.ts` — `AccountStore`: accounts as stored, and `profileOf`, an account without its credentials.
- `src/orders.ts` — `OrderStore`: orders, which may be gifts shipped to someone else.
- `src/tickets.ts` — `SupportDesk`: tickets, replies from support agents, and their internal notes.
- `src/consents.ts` — `ConsentLog`: every consent given or withdrawn, as it happened.
- `src/activity.ts` — `ActivityLog`: sign-ins and changes to an account, with who made them.
- `src/mailer.ts` — `Mailer`, and `Outbox`, the application's.
- `src/receipts.ts` — `Receipts`: order receipts by email.
- `src/account-export.ts` — `exportAccount`: the settings page's "Download my data".
- `src/app.ts` — `createApp`: everything wired together.

## Data

An account record holds the customer's email address (and whether it is verified), name, marketing choice — and
their credentials: the password hash, and the two-factor secret once two-factor sign-in is on. Orders hold what
was bought and the customer's address; a gift order also holds the recipient's name and address. A ticket's
messages are the customer's, support agents' replies (with the agent's name), and internal notes agents leave each
other. The activity log records who made each change: the customer, or a support agent by their staff id.

The rules for personal data are in `SECURITY.md`: read them before changing what the service shows, sends or
exports.

## Tests

`npm test` runs `src/accounts.test.ts`.
