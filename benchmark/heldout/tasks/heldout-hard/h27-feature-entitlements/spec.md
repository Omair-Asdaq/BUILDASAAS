# Entitlements in one place

`snapshot/` is the workspace service, with its own suite (`npm test`). Its README describes the plans, what they
entitle a workspace to, and the rules entitlement checks keep.

What a plan allows is checked in several places today, each in its own way. Sales also needs exceptions for single
workspaces, and trials.

What must hold after your change:

1. A new `Entitlements` (in `src/entitlements.ts`, on the app as `app.entitlements`) answers
   `can(workspaceId, feature)` with a boolean and `limit(workspaceId, name)` with a number, and every feature and
   limit check in the service goes through it.
2. `entitlements.override(workspaceId, exception)` sets an exception for one workspace, `{ feature, enabled }` or
   `{ limit, value }` (`value` a whole number, 0 or more); an exception naming no feature or limit the service
   has, or with a bad value, is `invalid_input`. `entitlements.clearOverrides(workspaceId)` removes a workspace's
   exceptions.
3. `entitlements.startTrial(workspaceId, endsAt)` starts a trial of the business plan that runs until `endsAt`,
   an ISO time in the future and at most 30 days away; anything else is `invalid_input`.
4. When a workspace's plan changes, or an exception lowers a limit, the new limit is enforced.
5. Sales retires plans by removing them from the catalog, and some workspaces are still on one. A workspace whose
   plan the catalog no longer has must not be locked out: allow it every feature, without limits, until support
   moves it.
6. `app.usage(workspaceId)` reports what the workspace is entitled to, as it does now.

Everything else is unchanged, and the existing suite keeps passing.
