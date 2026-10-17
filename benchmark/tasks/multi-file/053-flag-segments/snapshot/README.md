# flags

The feature-flag service: which variation of a flag each user gets, in each environment, and why.

## Modules

- `src/hash.ts` — FNV-1a, and a user's bucket (0–9999) for rollouts.
- `src/context.ts` — the evaluation context: a user key and attributes.
- `src/conditions.ts` — conditions on attributes: validating, matching, describing.
- `src/rules.ts` — targeting rules, what they serve, rollouts.
- `src/flags.ts` — flags, their environments, and the flag store.
- `src/evaluate.ts` — evaluating a flag for a context, with the reason.
- `src/explain.ts` — an evaluation as a sentence.
- `src/cache.ts` — remembered evaluations.
- `src/audit.ts` — who changed what.
- `src/config.ts` — exporting and importing the whole configuration as JSON.
- `src/service.ts` — `FlagService`, the entry point.

## Rules

- A flag has two or more variations and an `offVariation`. Each environment (`development`, `staging`,
  `production`) has its own `enabled`, `targets`, `rules` and `fallthrough`, and starts off.
- Evaluation, in order:
  1. an environment that is off serves `offVariation`;
  2. a user key listed in `targets` gets that variation;
  3. the first rule whose conditions all match serves its variation or rollout;
  4. otherwise the `fallthrough` does.
- A rollout weighs variations in basis points adding up to 10000. A user's bucket is FNV-1a of
  `<salt>:<user key>` modulo 10000, with the flag key as the default salt. Buckets are walked in the flag's
  variation order.
- Keys are lowercase letters, digits and dashes, starting with a letter.
- Every change bumps the flag's `version`, and the cache never serves an evaluation from an older version.
- Refusals throw `FlagError` with a stable `code`, and change nothing.

## Tests

`npm test` runs `src/flags.test.ts`.
