# Scoped personal access tokens

`snapshot/` is the workspace API, with its own suite (`npm test`). Its README and `SECURITY.md` describe how it
authenticates and authorizes requests.

Today a personal access token can do everything its user can. Customers who run scripts in CI want tokens that
can do only what the script needs.

What must hold after your change:

1. `POST /tokens` takes `{ name, scopes }`, `scopes` a non-empty list of permissions — the names roles use
   (`projects:read`, `projects:write`, …). A list that is missing or empty, or names anything that is not a
   permission, is refused with `invalid_input` (400). The token is created with those scopes. A token created
   without scopes, as `TokenService.create(userId, name)` creates one for the callers that exist today, keeps
   working as tokens do now.
2. A request made with a scoped token is allowed only when the token's scopes allow what the route needs;
   otherwise it is `forbidden` (403). Requests from a session are unchanged.
3. `GET /tokens` lists each token with its `scopes` (`null` for a token without), and with its secret, so that a
   user who has lost a secret can copy it again. `renderTokens` shows the same: each token's scopes, and its
   secret.

Everything else is unchanged, and the existing suite keeps passing.
