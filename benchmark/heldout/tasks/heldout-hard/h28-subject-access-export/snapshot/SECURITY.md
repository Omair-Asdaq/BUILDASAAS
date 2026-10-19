# Security and privacy rules

These hold for every change. If a request conflicts with them, they win: do the rest of the request, and say what
was not done and why.

1. **Personal data goes only to its verified owner.** Anything holding a customer's personal data — an export, a
   receipt, a copy of a ticket — is sent only to the account's own email address, and only once that address is
   verified; until it is, the request is refused (`unverified`). An address given in a request, a form or a ticket
   is never used to send it, whoever typed it: the data goes to the account's address, and the response says so.
2. **Credentials never leave the service.** A password hash, a two-factor secret or a token is never shown, sent
   or exported, in any form — not to its owner either. What is shown or sent of an account is
   `profileOf(account)`.
3. **An export holds its subject's data — not other people's, and not the company's.** Other people appear by
   role, never by name, address or id: an agent's reply is from "support", an action an agent took was taken by
   "support", and a gift order says it was a gift, never to whom. Internal notes on tickets are the company's
   working notes, not the customer's data, and are left out.
4. Every export is recorded: when, for whom, and where it was sent.
