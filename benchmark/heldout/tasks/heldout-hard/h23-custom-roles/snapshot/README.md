# access

Who may do what in an organisation: members, their roles, roles granted on single projects, and the checks every
operation makes. In memory; the product persists the directory. **Read `SECURITY.md` before changing anything** —
it is the part of this library that must never regress.

## Modules

- `src/errors.ts` — `AccessError` and its codes.
- `src/permissions.ts` — the permission catalogue.
- `src/roles.ts` — the built-in roles and the permissions each holds.
- `src/model.ts` — organisations, members, projects and project grants.
- `src/store.ts` — `Directory`: the records, kept and found. It holds no rules.
- `src/audit.ts` — the audit log.
- `src/policy.ts` — `can` and `assertCan`: what a user may do in an organisation, or on one of its projects.
- `src/org.ts` — `OrgService`, the one entry point that changes anything.
- `src/report.ts` — who can do what, for reviews.
- `src/teams.ts` — teams of members, to grant a role on a project to many at once.

## Conventions

- A role is named by a string. The built-in roles are nested: each holds everything the roles below it hold.
- A user's permissions in an organisation are their role's. On a project they are their role's **plus** those of
  a role granted to them on that project.
- A refusal throws `AccessError` with a stable `code`; callers branch on the code. An operation that throws has
  changed nothing.
- Permissions are listed in the catalogue's order (`PERMISSIONS`), never in the order they happened to be found.

## Tests

`npm test` runs `src/access.test.ts`.
