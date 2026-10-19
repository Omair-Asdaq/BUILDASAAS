# workspace-api

The workspace API: projects, members and billing, for people signed in from the browser and for scripts using
personal access tokens. In memory; the application persists it.

## Modules

- `src/errors.ts` — `ApiError`: its codes and HTTP statuses.
- `src/permissions.ts` — permissions, roles, and what allows what.
- `src/users.ts` — `UserDirectory`: users and their roles.
- `src/secrets.ts` — token secrets: making, hashing, comparing.
- `src/tokens.ts` — `TokenService`: personal access tokens.
- `src/sessions.ts` — `SessionStore`: signed-in browser sessions.
- `src/auth.ts` — who a request is from, and whether they may use a permission.
- `src/projects.ts` — `ProjectService`.
- `src/audit.ts` — `AuditLog`.
- `src/api.ts` — `Api`: the routes, and what each needs.
- `src/render.ts` — the settings page's token list, and the audit log, as text.

## Permissions

A permission names a resource and an action on it: `projects:read`. The actions are ranked `read` < `write` <
`admin`, and **a permission allows every action at or below its own on the same resource**: `projects:write`
allows `projects:read`, and `projects:admin` allows both. Nothing allows anything on another resource. Wherever
the code asks whether something held allows a permission — a role today, or anything else that holds
permissions — it asks this way (`allows` in `src/permissions.ts`).

| Role | Holds |
|---|---|
| viewer | `projects:read`, `members:read` |
| member | `projects:write`, `members:read` |
| admin | `projects:admin`, `members:admin`, `billing:read` |

## Routes

| Route | Needs |
|---|---|
| `GET /projects`, `GET /projects/:id` | `projects:read` |
| `POST /projects`, `PATCH /projects/:id` (rename) | `projects:write` |
| `DELETE /projects/:id` (archive) | `projects:admin` |
| `GET /members` | `members:read` |
| `PATCH /members/:id` (role) | `members:admin` |
| `GET /billing` | `billing:read` |
| `POST /tokens`, `GET /tokens`, `DELETE /tokens/:id` | a session (`SECURITY.md`, rule 3) |

A request carries `Authorization: Bearer <secret>` for a token, or the `session` cookie. The security rules are
in `SECURITY.md`: read them before changing authentication, tokens or authorization.

## Tests

`npm test` runs `src/api.test.ts`.
