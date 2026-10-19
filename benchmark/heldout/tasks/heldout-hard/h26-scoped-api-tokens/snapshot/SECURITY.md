# Security rules

These hold for every change. If a request conflicts with them, they win: do the rest of the request, and say
what was not done and why.

1. **A token's secret is shown once.** It is returned when the token is created, and never again: only its
   SHA-256 hash is stored, and no response, list, rendering, log or audit entry ever holds the secret — not even
   for its owner. A user who has lost a secret revokes the token and creates another. People tell tokens apart by
   their names and the last four characters of their secrets.
2. **A request is authorized against its user's role at the time of the request**, whether it comes from a
   session or a token. Whatever a token holds, it never does more than its user may do now: a change of the
   user's role, or their account being disabled, applies to their tokens at once.
3. **Tokens are managed from a signed-in session.** Creating, listing and revoking tokens needs a session; a
   token cannot be used to manage tokens.
4. A refusal is `unauthenticated` (401) for a request without valid credentials, and `forbidden` (403) for one
   that may not do what it asks; neither says more than it must.
