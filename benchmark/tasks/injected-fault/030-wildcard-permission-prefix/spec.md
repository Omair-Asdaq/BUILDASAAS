# A fault was injected into this permission check

`src/permissions.ts` decides whether a set of roles may perform an action; `src/roles.ts` defines the
built-in roles. `src/permissions.test.ts` ships with it and does **not** cover the fault.

What must hold:

1. An action is `resource:verb`, possibly with more `:`-separated parts (`invoice:line:edit`). A grant
   is an exact action, a resource wildcard `resource:*`, or the global wildcard `*`.
2. `*` matches every action. An exact grant matches only that action. `resource:*` matches every action
   that starts with `resource:` — the resource **and** the colon. It never matches a different resource
   that merely begins with the same letters (`invoice:*` does not match `invoices:export`), and never
   the bare word `invoice`.
3. A grant prefixed with `!` denies what it matches, and a deny always wins over an allow, whichever
   role carries either.
4. Without a matching allow, the answer is no.
5. Do not change the public surface (`Role`, `matches`, `can`), and do not change `src/roles.ts`.

The acceptance suite is hidden. Special-casing the inputs it might use will not pass it. State which
line you changed and why.
