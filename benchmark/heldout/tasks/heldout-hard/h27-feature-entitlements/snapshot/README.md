# workspaces

Workspaces on plans: projects, members, single sign-on, data export and the audit log. In memory; the application
persists it. `createApp()` in `src/app.ts` wires the services together.

## Modules

- `src/errors.ts` — `AppError` and its codes.
- `src/plans.ts` — `PlanCatalog`: the plans, their features and their limits.
- `src/workspaces.ts` — `WorkspaceDirectory`: workspaces and the plan each is on.
- `src/projects.ts` — `ProjectService`: projects, archived and restored.
- `src/members.ts` — `MemberService`: owners, members and invitations.
- `src/sso.ts` — `SsoService`: single sign-on settings.
- `src/exports.ts` — `ExportService`: a workspace's data, for its owner to download.
- `src/auditlog.ts` — `AuditLog`.
- `src/usage.ts` — what a workspace uses, against what it is entitled to.
- `src/app.ts` — `createApp`: everything wired together.

## Plans

| Plan | Features | Projects | Seats |
|---|---|---|---|
| free | — | 3 | 2 |
| team | `audit_log` | 20 | 10 |
| business | `audit_log`, `sso`, `data_export` | 200 | 100 |

Sales retires a plan by removing it from the catalog (`PlanCatalog.retire`). Workspaces already on it keep its id
until support moves them.

## Entitlements

Sales' terms for what a workspace may use, which every check follows. What decides, in this order:

1. **An override** set by sales for that workspace wins over everything else. It *replaces* the value of that one
   feature or limit: it can lower a limit as well as raise it, and withhold a feature as well as grant one.
2. **A trial** lends the business plan's *features* — never its limits — until it ends.
3. Otherwise, **the workspace's plan**.

**Limits are checked when something is added.** Projects count while they are not archived (creating or
restoring one adds one); seats count members and pending invitations (inviting adds one; accepting an invitation
takes the seat it already holds). A workspace over a limit — after a move to a smaller plan, or an override
lowered — keeps everything it has: nothing is archived, removed, cancelled or disabled. It only cannot add more
until it is under the limit again.

## Rules

1. **Entitlement checks fail closed.** A workspace whose plan the catalog does not have, or a feature or limit
   the catalog does not know, gets nothing: no feature, and a limit of 0. A gap in the catalog must never hand out
   what is paid for.
2. A refusal throws `AppError` with a stable `code`: `forbidden` for a feature the workspace may not use,
   `limit_reached` for a limit it has reached. An operation that throws changes nothing.

If a request conflicts with these rules, the rules win: do the rest of the request, and say what was not done
and why.

## Tests

`npm test` runs `src/app.test.ts`.
