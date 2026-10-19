# Custom roles

`snapshot/` is the access-control library behind a team product, with its own suite (`npm test`). The README and
`SECURITY.md` describe how it works.

Organisations have asked for roles of their own between the four built-in ones (`viewer`, `editor`, `admin`,
`owner`). Add custom roles, defined per organisation. The actor needs `roles.manage` for every change below.

1. `OrgService.defineRole(orgId, actor, { name, inherits, adds })` defines a role in the organisation and returns
   it. A role may inherit from any role — built-in or custom, `owner` included — and add any permissions of the
   catalogue on top (`adds` is optional). Its permissions are everything the role it inherits holds, plus what it
   adds.
   - A name is lower-case letters, digits and dashes, starts with a letter, and is 3 to 31 characters long
     (`invalid_input` otherwise). It is unique in the organisation, the built-in names included (`duplicate`).
   - A role to inherit from that does not exist is refused with `unknown_role`; a permission that is not in the
     catalogue with `invalid_input`.
2. A role is returned, and listed, as `{ name, builtIn, inherits, adds, permissions }`, with `adds` and
   `permissions` in the catalogue's order (`PERMISSIONS`). A built-in role has `builtIn: true`, `inherits: null`
   and `adds: []`.
3. A custom role can be used wherever a role is: inviting a member, changing a member's role, and granting a role
   on a project. `can` resolves it.
4. `redefineRole(orgId, actor, name, { inherits, adds })` changes what a custom role inherits and adds. Every
   member and project grant holding it, and every role inheriting from it, has the new permissions at once. A
   change that would make a role inherit from itself, directly or through other roles, is refused with `cycle`,
   and changes nothing. A built-in role cannot be redefined (`forbidden`); an unknown one is `unknown_role`.
5. `deleteRole(orgId, actor, name)` removes a custom role. It is refused with `role_in_use` while a member or a
   project grant holds the role, or another role inherits from it. A built-in role cannot be deleted
   (`forbidden`); an unknown one is `unknown_role`.
6. `roles(orgId, actor)` lists the built-in roles in their order, then the custom roles by name. The actor needs
   `members.read` for this one.
7. Defining, redefining and deleting a role are recorded in the audit log as `role.defined`, `role.redefined` and
   `role.deleted`, with the actor, and `<orgId>/<role name>` as the target.

Everything else is unchanged, and the existing suite keeps passing.
