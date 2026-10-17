# access

The access-control library of the document workspace. It decides who may do what to which document, says
why, and keeps an audit log of every decision.

## Modules

- `src/ids.ts` — the id format every user, team and resource follows.
- `src/roles.ts` — roles, actions, and which role allows which action.
- `src/users.ts` — the user directory; a deactivated user keeps their id but has no access.
- `src/teams.ts` — teams and their members.
- `src/resources.ts` — the tree of workspaces, folders and documents.
- `src/grants.ts` — grants of a role on a resource to a user or a team.
- `src/policy.ts` — the access decision and the access list of a resource.
- `src/audit.ts` — the audit log and the text of each entry.
- `src/service.ts` — `AccessService`, the entry point the application calls.

## Rules

- **Roles** rank `viewer` < `commenter` < `editor` < `owner`. `read` needs `viewer`, `comment` needs
  `commenter`, `write` needs `editor`, and `share` and `delete` need `owner`.
- **Inheritance**: a grant on a workspace or a folder reaches everything inside it.
- **Who a grant reaches**: a grant to a user reaches that user; a grant to a team reaches its members.
- **The deciding grant**: when several grants reach a user, the decision takes the highest role. Among
  equally high roles, the grant on the nearer resource wins (the resource itself before its folder, a
  folder before its workspace), then a grant to the user before a grant to a team, then the principal
  whose id sorts first. The decision's `via` names that grant.
- **Deactivated users** are denied everything, whatever they were granted.
- **Refusals** throw `AccessError` with a stable `code`, and change nothing.

## Tests

`npm test` runs `src/access.test.ts`.
