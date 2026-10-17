# Access can only be granted, never narrowed

`snapshot/` is `gatekeeper`, an authorization service: roles with permission patterns and inheritance,
users and nested groups, a resource tree, role bindings on any resource that hold for everything below it,
expiry, a decision cache, explanations, an audit log, access queries, policy documents, an access review,
a linter and an HTTP-style API. It has its own suite (`npm test`), and its README describes how a decision
is made.

Today a binding grants its role to everyone it names, everywhere below its scope, at any time. Teams need to
grant access under conditions ("only documents of their own department", "only from the office network"),
and to take access away below a grant ("contractors never read anything under `legal`").

What must hold after your change:

1. **Conditions.** `policy.bind({ role, subject, scope, condition })` accepts an optional `condition`, an
   expression. A binding with a condition grants its role only when the condition is `true` for the check.
   The language:
   - literals: `"text"` or `'text'`, numbers, `true`, `false`, `null`, and lists `[a, b, ...]`;
   - paths: `principal.<name>` (the user's attributes, and `id`), `resource.<name>` (the checked resource's
     attributes, and `id` and `type`), `request.<name>` (the context passed to `check`, empty when none). An
     attribute that is not there is `null`;
   - `==` and `!=` (equal when of the same kind and value; lists element by element), `<`, `<=`, `>`, `>=`
     (numbers with numbers or text with text; any other pair is not ordered and gives `false`), `in` (an
     element of a list, or a substring of a text), `!`, `&&`, `||`, and brackets. `!` binds tightest, then the
     comparisons and `in`, then `&&`, then `||`. `!`, `&&` and `||` take `true` or `false` (anything else
     fails), and `&&` and `||` work left to right, stopping as soon as the result is known;
   - the functions `startsWith(text, prefix)`, `endsWith(text, suffix)` and `lower(text)`.
   Only `true` counts: a condition that gives anything else, or fails (a function given a non-text, say),
   does not hold.
2. **Validation.** Binding with a condition that does not parse, calls an unknown function or a function with
   the wrong number of arguments, or uses a path whose root is not `principal`, `resource` or `request` is
   refused with an `AuthzError` coded `invalid_condition`, and nothing is bound.
3. **Context.** `check(principal, action, resource, context)` (on the authorizer and the service) takes an
   optional request context, an object of attribute values, readable as `request.<name>`.
4. **Denies.** `policy.deny({ subject, scope, permissions, condition, except })` (condition and except
   optional) returns a deny with an id `d-<n>`; `policy.removeDeny(id)` removes it. A deny covers checks by
   its subject (a user, or a member of a group, nested groups included) on its scope or anything below it,
   for an action matching one of its permission patterns, when its condition (if any) holds, unless the
   principal is, or is a member of, one of the `except` subjects. A covering deny refuses the check, whatever
   the bindings grant. Subjects and scopes must exist (`not_found`); patterns are checked like a role's.
5. **Decisions.** `check` returns `{ allowed, reason }` and, when it applies, `bindingId` or `denyId`. Reasons:
   `unknown_principal`, `disabled_principal`, `unknown_resource` (as today), then `denied` (with the id of
   the covering deny on the nearest scope, the oldest there), `allowed` (with the granting binding: nearest
   scope, then oldest, as today), `condition_not_met` (no binding grants, but one would if its condition
   held), and `no_matching_binding`.
6. **Explain.** `explain` keeps listing the bindings considered, now with the outcome `condition_false` for
   one whose condition does not hold, and lists the denies on the resource's scope chain in `denies`, each as
   `{ denyId, scope, outcome }` with outcome `denied`, `excepted`, `not_covered` (another subject or no
   matching pattern) or `condition_false`.
7. **Caching.** Decisions are still cached, but a cached decision is never reused once the principal's or the
   resource's attributes have changed, once any deny has been added or removed, for a check whose request
   context differs, or once a binding it rested on has expired (the binding that granted it, as today, or a
   binding whose condition was not met).
8. **Queries and audit.** `accessibleResources` and `whoCan` give the decisions `check` gives with no
   context. Each decision in the audit log records its `reason`, and its `bindingId` or `denyId`.
9. **Documents.** Exporting and importing a policy keeps binding conditions and denies (with their ids,
   conditions and exceptions). Importing a binding or deny with an invalid condition is refused with
   `invalid_condition`, and a deny whose subject or scope does not exist with `not_found`.
10. **Review.** In the access review, each binding of a user's row says whether it is `conditional`, and each
    row lists the ids of the denies that name the user or one of their groups, in `denies`.

Everything else holds as before: bindings without conditions grant as they do today, and the existing suite
passes.
