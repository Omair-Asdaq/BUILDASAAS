# Teams inside teams

`snapshot/` is the access-control library of a document workspace: users, teams, a tree of workspaces,
folders and documents, role grants, the access decision, and the audit log. It has its own suite
(`npm test`), and its README describes the rules it already follows.

Customers with large organisations ask for nested teams. Today they cannot set up a `design` team that
contains `web` and `mobile`, so they grant every folder to every small team one by one, and forget some.

What must hold after your change:

1. `AccessService` gains `setParentTeam(teamId, parentTeamId)`. It puts a team inside another, or takes it
   out when `parentTeamId` is `null`. A team sits inside at most one team, so setting a new parent moves
   it. `teams.get(teamId)` reports the parent as `parentId` (`null` when it has none).
2. A member of a team counts as a member of every team above it, at any depth. A grant to a team therefore
   reaches the members of its sub-teams, of their sub-teams, and so on. This holds everywhere the library
   decides or reports access: a check (`check`/`can`) and a resource's access list (`accessList`). Moving
   a team out, or removing a member, takes away the access it gave. A deactivated user still has no access.
3. A team cannot be put inside itself or inside any of its own sub-teams: that is refused with an
   `AccessError` coded `team_cycle`, and nothing changes. An unknown team, on either side, is refused as
   `unknown_team`.
4. Deleting a team that has sub-teams is refused with `team_has_subteams`, and nothing changes. A team
   whose sub-teams have all been moved out can be deleted as before.
5. `everyone(teamId)` returns the ids of the team's direct members and the members of all its sub-teams,
   each once, sorted. `teams.members(teamId)` still returns the direct members only.
6. A decision's `via` gains `through`: for a grant to a team, the chain of teams from one the user is
   directly in up to the granted team, in that order (`['web', 'frontend', 'design']`, or just
   `['design']` for a direct member). For a grant to the user, it is `[]`. If the user reaches the granted
   team in more than one way, the shortest chain wins, then the one that starts with the team whose id
   sorts first. A row of the access list carries the same `via` a check of that user would.
7. Which grant decides a role is unchanged (see the README). Two grants to different teams that tie on
   everything else are still ordered by team id, however deep the user is in either team.
8. The audit text of a decision that comes through sub-teams names them in brackets after the granted
   team, from the team the user is directly in, upwards:
   `ana may write roadmap: editor via team:design (through team:web, team:frontend) on product`. A decision
   whose chain is a single team, or a user grant, reads exactly as it does today.

Everything else is unchanged, and the existing suite keeps passing.
