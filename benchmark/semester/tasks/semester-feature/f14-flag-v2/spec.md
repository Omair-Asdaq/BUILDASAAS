# An authored feature spec: flag (isEnabled), hidden acceptance.

Implement a deterministic percentage rollout in `isEnabledV2`:
- `percent` of `0` includes nobody and `100` includes everybody.
- For `0 < percent < 100`, compute `hash = 0`; for each character `c` of `userId`,
  `hash = (hash * 31 + c.charCodeAt(0)) % 1000`; include the user when `hash % 100 < percent`.
- The decision is stable for a given id and percent; it uses no randomness or current time.

Fix `isEnabledV2(userId: string, percent: number)` in `src/index.ts`. Keep the exported signature.
