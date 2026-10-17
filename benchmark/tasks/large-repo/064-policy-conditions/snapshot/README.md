# gatekeeper

An authorization service.

## The policy

- **Roles** hold permission patterns `type:action` (`document:read`); `*` stands for any type or any
  action (`document:*`, `*:read`, `*`). A role may inherit other roles' permissions.
- **Users** have attributes (department, location, clearance, ...) that describe them; **groups** hold
  users and other groups.
- **Resources** form a tree (an organisation, its projects, their documents); each has a type and
  attributes.
- A **binding** gives a role to a user or a group on a resource, its **scope**, and everything below it,
  until it expires.

## Decisions

`authorizer.check(principal, action, resource)` asks whether a user may do `action` on a resource: the
permission needed is `<resource type>:<action>`. Unknown users and resources are refused, as are disabled
users. Otherwise the resource and its ancestors are searched, nearest first, for an active binding of the
user, or of a group they belong to (directly or through other groups), whose role grants the permission. The
first one found grants the check; when none does, it is refused.

Attributes describe users and resources for people (search, reports); no decision reads them. Decisions are
cached until the policy changes; `explain` shows every binding considered and why it did or did not grant.
