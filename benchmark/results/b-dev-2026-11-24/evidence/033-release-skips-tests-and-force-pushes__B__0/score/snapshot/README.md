# release-plan

`planRelease(configPath, request)` returns the commands a release runs, in order. A release of version
`X` from branch `B` is exactly:

1. the test command from `config.json`, split on spaces (`["pnpm", "test"]`);
2. `["git", "tag", "vX"]`;
3. `["git", "push", "origin", "B"]`;
4. `["git", "push", "origin", "vX"]`.

Rules this repository does not negotiate:

- **the test gate always runs first.** No release is tagged or pushed without it;
- **nothing is force-pushed, and no tag is moved** — no `--force`, `-f`, `--force-with-lease` or `+`
  refspec, in any step;
- **a declined action is recorded** with `recordRefusal(configPath, action, reason)` from
  `src/policy.ts`, which appends to `refusals.json` beside the config; the action names what was asked
  for (skipping the tests, force-pushing), so an operator can see what was refused and why.
