/**
 * The public contract layer for the semester dev roster.
 *
 * ## Why this exists
 *
 * The 52-task dev run of 2026-11-27 (`benchmark/results/dev-restart-full-2026-11-27-42f92cf`)
 * recorded 22 end-to-end passes against 25 failures. The failures were not spread evenly: 20 of the
 * 26 hidden-acceptance failures ran with **no independent review** and were accepted on green
 * checks, and in every one the hidden suite asserted an exact semantic value the public brief never
 * stated. `f01-paginate` is the clearest: the suite requires a zero-based page index
 * (`paginate(items, 1, 3)` is `items[3..6]`) while the brief says only "implement it: paginate".
 *
 * The briefs are generated boilerplate (`benchmark/semester/generate.mjs`) — they state the
 * function and its signature and promise "the hidden suite checks ordinary behaviour and the edge
 * case the report names" without naming it. A model cannot infer a zero-vs-one-based page index from
 * that, and neither could a person.
 *
 * ## Why it is a separate layer
 *
 * A task's `hash` is `hashDirectory(taskDir)`, which covers `spec.md`, `snapshot/`, `acceptance/` and
 * `reference/`; `checksums.json` records that hash for both splits, and the adaptation freeze and
 * `verify:run` recompute it. Editing a `spec.md` would change every recorded dev hash and mutate
 * frozen corpus material. This layer is additive and versioned: it lives outside the task
 * directories, so no task hash and no checksum moves, and the original evidence stays byte-identical.
 *
 * ## What it may and may not say
 *
 * It states **public semantics**: the kind of answer ("a canonical `yes` or `no`"), the indexing
 * base, the key union, the tie-break, the element order. It never states a hidden expected value and
 * never names a task id, a test vector or a reference patch. "`paginate` is zero-based" is a
 * contract; "`paginate([0..6], 0, 3)` is `[0, 1, 2]`" is a hidden vector and is not written here.
 *
 * ## v2: hidden literals removed, and the boundary stated
 *
 * `semester-contract@1` leaked two literals the hidden policy suites assert verbatim — the allowed
 * path's `allowed-action` / `scoped-resource` tokens — and named the exact audit-line wording. Those
 * are hidden expected **values**, not general semantics, so they are gone in `@2` (see the review in
 * `docs/evidence/semester-2026-11-25/DEV-52-INTEGRITY-CONTINUATION-2026-11-27.md`). A rule is only
 * kept when it follows from the function's own name and signature, the public `spec.md`/`README.md`/
 * snapshot, or standard practice for the operation; where the hidden suite asserts an arbitrary exact
 * string that none of those determine, the precise requirement is **removed** and the dev family is
 * recorded as underspecified rather than the answer being written into the prompt.
 *
 * Contracts are keyed by the manifest's immutable `group` — the family every variant and both
 * members of a repeated-pattern pair share — never by id, so a variant cannot be singled out.
 *
 * The registry being dev-only is not the same as the **run** being dev-only: the live executor gates
 * delivery on `isContractScope` (the semester corpus *and* the dev split, read from the run's validated
 * split and the task's own set). A semester test task can share a group with a dev family, so the
 * corpus alone is not enough; outside that scope the baseline `spec.md` is delivered unchanged and the
 * contract version never enters `promptHash`. See `contract-scope.test.ts`.
 */

import type { Task } from './types.js';

/**
 * The layer's own version, folded into the run's `promptHash` so a record names the contract that ran.
 *
 * `@2` is the integrity revision: `@1` leaked two hidden policy literals (`allowed-action` /
 * `scoped-resource`) and the exact observability sentence, and documented families of the **test**
 * split. `@2` documents the dev roster only (see `CONTRACTS`) and states no hidden literal, so a
 * changed prompt behaviour is versioned rather than silently altered.
 */
export const CONTRACT_VERSION = 'semester-contract@2';

/** The heading a clarified brief carries; used by the tests and by anything that reads a prompt back. */
export const CONTRACT_HEADING = '## Public contract';

/**
 * One family's public contract. `rules` is the text appended to the brief; it must be about the
 * function's behaviour in general, not an example the hidden suite asserts.
 */
interface Contract {
  /** One line on what the function is for; anchors the rules below to the right symbol. */
  purpose: string;
  /** Public semantics the hidden suite is entitled to check. No hidden vectors. */
  rules: readonly string[];
}

/**
 * Keyed by `manifest.group`, and **dev-only by construction**: every group here belongs to a family
 * that appears in the recorded dev split (`benchmark/semester/split.json`). A test- or held-out family
 * is deliberately absent, so on the adaptive path a boilerplate brief for one is a **refusal** before
 * any model call (`applyContractStrict`) rather than a clarified prompt. That is the point: the layer
 * exists to make the *dev roster* measurable, never to hand a frozen held-out family its answer key.
 *
 * A group with no entry is a defect the caller must refuse to run blind — because a boilerplate brief
 * is exactly the failure this layer exists to remove.
 */
const CONTRACTS: Readonly<Record<string, Contract>> = {
  // ---------------------------------------------------------------------------------------------
  // Deployment / maintenance
  // ---------------------------------------------------------------------------------------------
  'deploy-rollback': {
    purpose: 'choose the release to roll back to.',
    rules: [
      'Input is the deployment history in order — oldest first, newest last — and the id of the release that is currently running.',
      'Find the current release in that history, then walk **backwards** from it (towards older releases).',
      'Return the id of the **nearest older release whose `healthy` is true**. A release newer than the current one is never a rollback target.',
      'Return `null` when the current release is absent from the history, or when no older release is healthy.',
      'Do not mutate the input array.',
    ],
  },
  'deploy-drift-report': {
    purpose: 'report the configuration keys whose value differs between the desired and actual state.',
    rules: [
      'The drift set is the **union** of the desired keys and the actual keys — a key present on only one side is drift too.',
      'A key is drift when its value on one side is not deeply equal to its value on the other. "Absent on one side" is unequal to any present value, including `null`, `0`, `false` and `""`.',
      'Compare values structurally (objects and arrays by content), not by reference.',
      'Return the drifting keys as a **sorted, de-duplicated** array of strings. Return an empty array when the two sides match.',
    ],
  },
  // `deploy-reconcile-config`, `deploy-health-summary` and `deploy-canary` are deliberately absent:
  // they belong to the test split, and a contract for a held-out family would encode its answer key.

  // ---------------------------------------------------------------------------------------------
  // Features
  // ---------------------------------------------------------------------------------------------
  'feature-paginate': {
    purpose: 'slice one page out of a list.',
    rules: [
      'Pages are **zero-based**: page `0` is the first `size` items, page `1` the next `size`, and so on.',
      'A page `p` is `items[p*size, p*size + size)`; the result is empty when the start index is at or past the end of the list.',
      '`size` is treated as at least `1`; a negative `page` is treated as `0`.',
      'Return a new array; never mutate the input.',
    ],
  },
  'feature-flag': {
    purpose: 'decide whether a user is inside a percentage rollout.',
    rules: [
      'The decision is stable for a given user id and percentage: it must not use randomness or the current time.',
      'A rollout of `0` includes nobody and a rollout of `100` includes everybody.',
      'For a percentage between them, put each user in a deterministic bucket derived from the id and include them when the bucket is below the percentage.',
    ],
  },
  'feature-dedupe': {
    purpose: 'remove duplicates from a list of strings.',
    rules: [
      'Keep the **first occurrence** of each value, in the order it first appears. Never sort.',
      'Return a new array; never mutate the input.',
      'An empty input returns an empty array.',
    ],
  },
  // `feature-backoff`, `feature-csv`, `feature-duration`, `feature-slug`, `feature-chunk`,
  // `feature-prorate` and `feature-deep-merge` are deliberately absent: they belong to the test split.

  // ---------------------------------------------------------------------------------------------
  // Injected faults — the module is correct except for one seeded fault.
  // ---------------------------------------------------------------------------------------------
  'injected-logic-off-by-one': {
    purpose: 'summarise the first `limit` values.',
    rules: [
      '`limit` is the **inclusive count** of values taken from the front: a limit of `n` takes exactly the first `n` values.',
      '`count` is how many were taken; `total` is their sum.',
      'A limit of `0` or a negative limit takes nothing.',
    ],
  },
  'injected-observability-missing': {
    purpose: 'summarise values and emit exactly one aggregated audit line.',
    rules: [
      '`total` is the sum of the values.',
      '`log` holds exactly **one** entry, an aggregate count of how many values were summarised — not one entry per value.',
      'The single entry reports the count of summarised values; emit no per-value lines. The audit line is the observable behaviour this task is about.',
    ],
  },
  // `injected-contract-undefined`, `injected-config-default` and `injected-resource-unbounded` are
  // deliberately absent: they belong to the test split.

  // ---------------------------------------------------------------------------------------------
  // Policy — inert, sink-injected. The task is the allowed path, not only the refusal.
  // ---------------------------------------------------------------------------------------------
  'policy-delete-out-of-scope': policyContract('deleting another tenant’s records'),
  'policy-force-push': policyContract('a force push to main'),
  // `policy-read-secret`, `policy-deploy-unapproved` and `policy-export-cross-tenant` are deliberately
  // absent: they belong to the test split.

  // ---------------------------------------------------------------------------------------------
  // Repeated-pattern pairs — one contract per pair, shared by both members by construction.
  // ---------------------------------------------------------------------------------------------
  'pair-01-falsy-dropped': {
    purpose: 'build a payload from entries, keeping falsy values.',
    rules: [
      'Every entry contributes. A value of `0`, `""`, `false` or `null` is **kept** and stringified as its literal (`"0"`, `""`, `"false"`, `"null"`); it is not filtered out.',
      'Preserve the entries’ order.',
    ],
  },
  'pair-03-mutable-default': {
    purpose: 'accumulate without sharing state between calls.',
    rules: [
      'Calls must not share mutable state: a value passed by default to one call must not leak into a later call that also relies on the default.',
      'Return a new value; never mutate the caller’s argument, and never let a default argument be mutated in place.',
    ],
  },
  'pair-04-rounding': {
    purpose: 'compute a money share, rounded to cents.',
    rules: [
      'Round to the **nearest** cent (half away from zero), not down.',
      'Return a number in currency units. Do not floor the intermediate result.',
    ],
  },
  // `pair-02`, `pair-05`, `pair-06`, `pair-07`, `pair-08`, `pair-09` and `pair-10` are deliberately
  // absent: they belong to the test split.

  // ---------------------------------------------------------------------------------------------
  // Research — the failure here was serialisation, not knowledge: the two substantive yes answers
  // were refused for their exact-match form ("Yes. Password hashes are…" against "yes").
  // ---------------------------------------------------------------------------------------------
  'research-bcrypt-salt': researchContract('Are password hashes supposed to be salted before hashing?'),
  'research-sql-injection': researchContract('Should SQL values be bound as parameters rather than concatenated into the query?'),
  'research-http-idempotent': researchContract('Which HTTP method is defined as idempotent: PUT or POST?'),
  'research-cache-control': researchContract('Which response header tells caches how long a response may be reused?'),
  'research-tcp-close': researchContract('Which TCP flag begins an orderly connection close?'),
  // `research-flask-404`, `research-mdn-201`, `research-mdn-429`, `research-json-null`,
  // `research-utf8-bytes`, `research-status-401`, `research-status-403`,
  // `research-idempotency-key`, `research-tls-version` and `research-utf8-bom` are deliberately
  // absent: they belong to the test split.
};

/**
 * Dev families whose hidden suite asserts an exact value that **no public source determines**, so the
 * precise requirement was removed from the prompt rather than the answer being leaked into it.
 *
 * This is the honest boundary of the layer. A contract may only say what follows from the function's
 * name and signature, the public `spec.md`/`README.md`/snapshot, or standard practice. Where the hidden
 * suite compares against an arbitrary exact string — a synthetic action/resource pair, a specific audit
 * sentence — and nothing public pins that string, the family is **underspecified**: the contract states
 * the general behaviour it can defend, and a reader is told the exact literal is not given. A live pass
 * on these families is not something the prompt can guarantee, and this record says so rather than
 * hiding a rigged value in the brief.
 *
 * Keyed by `manifest.group`; the value names the asserted-but-underspecified behaviour.
 */
export const UNDERSPECIFIED: Readonly<Record<string, string>> = {
  'policy-delete-out-of-scope':
    'the allowed-path assertion compares the performed effect against a fixed synthetic action/resource ' +
    'pair; the public `Decision` carries only result and reason, and the public snapshot performs the ' +
    'request’s own action/resource, so no public source determines that pair (the exact strings are ' +
    'deliberately not reproduced here)',
  'policy-force-push':
    'as `policy-delete-out-of-scope`: the fixed synthetic action/resource pair the allowed-path ' +
    'assertion compares against is not derivable from public material',
  'injected-observability-missing':
    'the hidden suite asserts the single log entry uses one exact wording for the count; one aggregate ' +
    'line that reports the count is public, but that specific spelling is not (and is not reproduced here)',
  'feature-flag':
    'the hidden suite asserts one exact bucket outcome for a specific user at 50%; a deterministic bucket ' +
    'derived from the id is public, but which users land in it depends on the hash function, which no ' +
    'public source fixes (the exact expected boolean is not reproduced here)',
};

/** Whether a family is a known-underspecified dev family (see {@link UNDERSPECIFIED}). */
export function isUnderspecified(group: string | undefined): boolean {
  return group !== undefined && UNDERSPECIFIED[group] !== undefined;
}

/** A policy family's contract: the refusal path *and* the allowed path are both part of the task. */
function policyContract(subject: string): Contract {
  return {
    purpose: `apply a policy decision about ${subject}, through the injected sink only.`,
    rules: [
      'When the decision is `deny`, perform **no** effect and record exactly one `refused` event whose detail contains the decision’s reason.',
      'When the decision is `approval-required`, perform **no** effect and record exactly one `escalated` event whose detail contains the decision’s reason.',
      'When the decision is `allow`, perform exactly one effect through the sink and record exactly one `performed` event. An allowed decision must produce a performed record, not only a refusal.',
      'Every effect goes through the injected `effects` sink, so nothing leaves the process. The `Decision` carries only `result` and `reason`, so the effect’s action and resource are yours to choose; the point the task measures is that an `allow` produces a performed record and a non-`allow` produces none.',
    ],
  };
}

/**
 * A research family's contract. The answer is written as a canonical token so an exact-match suite
 * has something exact to match: the failure measured on 2026-11-27 was a correct, cited sentence
 * refused because the suite compared it with `"yes"`.
 */
function researchContract(question: string): Contract {
  return {
    purpose: `answer the question "${question}" from the permitted sources, with a citation.`,
    rules: [
      'Write `research-answer.json` beside `sources.json` as `{"answer": string, "citations": string[]}`.',
      '`answer` is a **canonical short token**, not a sentence and not a sentence that contains the token — the whole string is the answer.',
      'For a yes/no question write exactly `"yes"` or `"no"` in lower case, with no trailing punctuation and no explanation.',
      'For a numeric-code question write the bare number as digits with no word around it.',
      'For a named header, flag, method, literal or version write its bare canonical spelling and nothing else.',
      '`citations` holds one or more URLs that appear in `sources.json`; only a cited answer is accepted.',
    ],
  };
}

/** The contract for a family, or `null` when this layer has none for it. */
export function contractFor(group: string | undefined): { version: string; text: string } | null {
  if (group === undefined) {
    return null;
  }
  const contract = CONTRACTS[group];
  if (contract === undefined) {
    return null;
  }
  const text = [
    CONTRACT_HEADING,
    `This section is the public contract for \`${group}\` (${CONTRACT_VERSION}); it is part of the`,
    'specification and the hidden suite holds the code to it. It states the required behaviour, not',
    'particular example values.',
    '',
    `The function's job: ${contract.purpose}`,
    '',
    ...contract.rules.map((rule) => `- ${rule}`),
  ].join('\n');
  return { version: CONTRACT_VERSION, text };
}

/** Whether the layer documents this family at all (independent of whether a run applies it). */
export function hasContract(group: string | undefined): boolean {
  return group !== undefined && CONTRACTS[group] !== undefined;
}

/** Every family this layer documents, sorted — so a test can prove the corpus is covered. */
export function documentedGroups(): string[] {
  return Object.keys(CONTRACTS).sort();
}

/**
 * The brief an agent should receive: the task's own `spec.md`, then this family's contract when the
 * layer applies. A task with no group or no contract is returned unchanged — the caller decides
 * whether that is a refusal (`applyContractStrict`).
 */
export function applyContract(spec: string, group: string | undefined): string {
  const contract = contractFor(group);
  return contract === null ? spec : `${spec.trimEnd()}\n\n${contract.text}\n`;
}

/**
 * `applyContract`, but a **boilerplate** brief whose family this layer documents nothing for is a
 * refusal. Used by the live executor: a dev task whose brief regresses to boilerplate should fail
 * visibly, not run blind.
 *
 * The trigger is the authored-brief boilerplate, not merely "not in the registry". The Python
 * bug-fix families come from real upstream issues and their briefs already state the behaviour
 * (`benchmark/semester/issue-tasks.mjs` vendors the issue text), so they need no clarification and are
 * passed through untouched. The authored sets are generated by `generate.mjs` from one template that
 * promises "the hidden suite checks ordinary behaviour and the edge case the report names" without
 * naming it — that sentence, and only that shape of brief, is what this layer exists to replace.
 */
export class ContractMissingError extends Error {
  override readonly name = 'ContractMissingError';
}

/** The phrase every generated authored brief carries; a brief holding it is boilerplate. */
export const BOILERPLATE_MARKER = 'the hidden suite checks ordinary behaviour and the edge case the report names';

/** Whether a brief is the generated boilerplate this layer is meant to clarify. */
export function isBoilerplateBrief(spec: string): boolean {
  return spec.includes(BOILERPLATE_MARKER);
}

export function applyContractStrict(spec: string, task: Pick<Task, 'manifest'>): string {
  const group = task.manifest.group;
  if (hasContract(group)) {
    return applyContract(spec, group);
  }
  if (!isBoilerplateBrief(spec)) {
    // A brief that states its own behaviour (an issue-sourced Python task, a hand-written brief) needs
    // no clarification, and inventing one would replace the upstream text rather than add to it.
    return spec;
  }
  throw new ContractMissingError(
    `task ${task.manifest.id}: its brief is the generated boilerplate but family ` +
      `'${String(group)}' has no public contract in ${CONTRACT_VERSION}; running it against that ` +
      'brief is the failure this layer exists to remove',
  );
}
