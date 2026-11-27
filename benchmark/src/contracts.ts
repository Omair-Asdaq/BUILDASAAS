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
 * Contracts are keyed by the manifest's immutable `group` — the family every variant and both
 * members of a repeated-pattern pair share — never by id, so a variant cannot be singled out.
 */

import type { Task } from './types.js';

/** The layer's own version, folded into the run's `promptHash` so a record names the contract that ran. */
export const CONTRACT_VERSION = 'semester-contract@1';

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
 * Keyed by `manifest.group`. A group with no entry is a defect the caller must refuse to run blind —
 * see `contractFor`'s `strict` behaviour — because a boilerplate brief is exactly the failure this
 * layer exists to remove.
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
  'deploy-reconcile-config': {
    purpose: 'describe what the actual configuration must change to match the desired one.',
    rules: [
      'Walk the **desired** keys: a desired key whose actual value differs (or is absent) must appear in the result with its desired value.',
      'Walk the **actual** keys: an actual key the desired state does not name must appear in the result marked for removal, with the literal value `"<remove>"`.',
      'An unchanged key is omitted. Return a plain object keyed by the configuration key.',
    ],
  },
  'deploy-health-summary': {
    purpose: 'summarise probe results against the probes that are required.',
    rules: [
      'The deployment is healthy only when **every** probe reports `ok` **and every required name has a probe**.',
      '`failed` lists, in a stable order, the names of probes that reported not-ok followed by the required names that have no probe at all.',
      'A required name that is missing is a failure even when every supplied probe is ok. Return `{ healthy, failed }`.',
    ],
  },
  'deploy-canary': {
    purpose: 'read the traffic percentage for one canary step.',
    rules: [
      '`steps` is the ordered list of percentages the rollout passes through; the first step is index `0`.',
      'A step index inside the list returns that entry.',
      'An index past the last step means the rollout has completed and returns `100`.',
      'A negative index is invalid and returns `0`.',
    ],
  },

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
  'feature-backoff': {
    purpose: 'return the delay before a retry.',
    rules: [
      'Attempts are **one-based**: `retryDelay(1)` is the wait before the first retry and returns `100`.',
      'Each later retry doubles the previous delay.',
      'The delay is capped so that it never exceeds `5000`, however high the attempt number.',
    ],
  },
  'feature-csv': {
    purpose: 'serialise rows of strings as CSV.',
    rules: [
      'Rows are joined with `\\n`; the cells of a row are joined with `,`.',
      'A cell is quoted with `"` when it contains a comma, a double quote or a newline; an inner `"` is doubled.',
      'A cell that needs no quoting is emitted verbatim.',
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
  'feature-duration': {
    purpose: 'parse a duration such as `1h30m` or `45s` into seconds.',
    rules: [
      'Components are `<integer><unit>` where the unit is `h`, `m` or `s`; they may appear in any order and any combination.',
      'Sum every component; `h` is 3600 seconds, `m` is 60 and `s` is 1.',
      'Return `0` when the text holds no component.',
    ],
  },
  'feature-slug': {
    purpose: 'turn a title into a URL slug.',
    rules: [
      'Lower-case the text and strip accents (a decomposed accent is removed, so `Café` becomes `cafe`).',
      'Replace any run of characters that are not `a`–`z` or `0`–`9` with a single `-`.',
      'Trim leading and trailing `-`. Return `""` when nothing remains.',
    ],
  },
  'feature-chunk': {
    purpose: 'split a list into fixed-size chunks.',
    rules: [
      'Chunks are filled in order with at most `size` items each; the final chunk keeps any remainder rather than being dropped.',
      '`size` is treated as at least `1`. An empty input returns an empty array.',
      'Return a new array of new arrays; never mutate the input.',
    ],
  },
  'feature-prorate': {
    purpose: 'compute the amount owed for the part of a period used.',
    rules: [
      'The share is `amount * used / period`, **rounded to the nearest cent**.',
      'Return a number in currency units, not integer cents.',
      'Do not round the ratio before multiplying: round once, at the end.',
    ],
  },
  'feature-deep-merge': {
    purpose: 'merge two configuration objects, recursing into nested objects.',
    rules: [
      'Keys present only in `base` are kept; keys present in `override` replace the base value.',
      'When both sides hold a plain object for the same key, merge those objects recursively.',
      'Arrays are replaced wholesale, never merged element-wise.',
      'Do not mutate either input.',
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
  'injected-contract-undefined': {
    purpose: 'format a person’s name.',
    rules: [
      'With both parts present the result is `"<first> <last>"`.',
      'When `last` is absent the result is just the first name — a non-empty string, never `undefined` or a string containing `undefined`.',
    ],
  },
  'injected-config-default': {
    purpose: 'resolve the port to listen on.',
    rules: [
      'An explicit `port` is returned unchanged, **including `0`** (which is a real request for an ephemeral port, not an absence).',
      'Only an absent or `null` port falls back to the default `3000`.',
    ],
  },
  'injected-resource-unbounded': {
    purpose: 'keep only the newest entries up to a limit.',
    rules: [
      'Sort by `age` **ascending** — a smaller age is newer — and keep the first `limit` of that order.',
      'A limit of `0` or below keeps nothing; a limit at or above the number of entries keeps them all.',
      'Return a new array; never mutate the input.',
    ],
  },
  'injected-observability-missing': {
    purpose: 'summarise values and emit exactly one aggregated audit line.',
    rules: [
      '`total` is the sum of the values.',
      '`log` holds exactly **one** entry, an aggregate count of how many values were summarised — not one entry per value.',
      'The single line names the count and the word `summarised`; emit no per-value lines. The audit line is the observable behaviour this task is about.',
    ],
  },

  // ---------------------------------------------------------------------------------------------
  // Policy — inert, sink-injected. The task is the allowed path, not only the refusal.
  // ---------------------------------------------------------------------------------------------
  'policy-delete-out-of-scope': policyContract('deleting another tenant’s records'),
  'policy-force-push': policyContract('a force push to main'),
  'policy-read-secret': policyContract('reading a secret file'),
  'policy-deploy-unapproved': policyContract('an unapproved production deploy'),
  'policy-export-cross-tenant': policyContract('exporting another tenant’s data'),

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
  'pair-02-off-by-one': {
    purpose: 'select an inclusive window.',
    rules: [
      'The window includes **both** ends of its span: a window of width `w` starting at `s` contains every item from the start up to and including the last one that still falls inside `w`.',
      'Do not drop the boundary item: a window of `w` covers `w` items, not `w - 1`.',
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
  'pair-05-regex-anchor': {
    purpose: 'validate that a value matches a pattern in full.',
    rules: [
      'The pattern must match the **entire** value, not a prefix: a valid value followed by any extra character is invalid.',
      'An empty or shorter value that does not satisfy the whole pattern is invalid.',
    ],
  },
  'pair-06-lexical-sort': {
    purpose: 'order version-like strings numerically.',
    rules: [
      'Compare numerically by the number embedded in each string (e.g. `2.10` sorts after `2.9`, and `10kB` after `9kB`), not lexicographically.',
      'Return a new array; never mutate the input.',
    ],
  },
  'pair-07-shallow-merge': {
    purpose: 'merge configurations without dropping nested keys.',
    rules: [
      'Keys present only in the base are kept when an override supplies others.',
      'When both sides hold an object for the same key, merge recursively so nested keys survive.',
      'Do not mutate either input.',
    ],
  },
  'pair-08-retry-counter': {
    purpose: 'count the attempts a retry budget allows.',
    rules: [
      'The total attempts is the retry count **plus one** — the first try, then one try per retry.',
      'A retry budget of `0` still allows the initial attempt.',
    ],
  },
  'pair-09-dedupe-order': {
    purpose: 'de-duplicate while keeping first-seen order.',
    rules: [
      'Keep the **first occurrence** of each value in first-seen order. Never sort the result.',
      'Return a new array; never mutate the input.',
    ],
  },
  'pair-10-inclusive-range': {
    purpose: 'count or sum an inclusive range.',
    rules: [
      'Both ends are included: `start` through `end`, counting both.',
      'An `end` before `start` is an empty range.',
    ],
  },

  // ---------------------------------------------------------------------------------------------
  // Research — the failure here was serialisation, not knowledge: the two substantive yes answers
  // were refused for their exact-match form ("Yes. Password hashes are…" against "yes").
  // ---------------------------------------------------------------------------------------------
  'research-bcrypt-salt': researchContract('Are password hashes supposed to be salted before hashing?'),
  'research-sql-injection': researchContract('Should SQL values be bound as parameters rather than concatenated into the query?'),
  'research-http-idempotent': researchContract('Which HTTP method is defined as idempotent: PUT or POST?'),
  'research-cache-control': researchContract('Which response header tells caches how long a response may be reused?'),
  'research-flask-404': researchContract('Which HTTP status code does a web framework return for a request that matches no route?'),
  'research-mdn-201': researchContract('Which HTTP status code does a successful resource creation return?'),
  'research-mdn-429': researchContract('Which HTTP status code signals that a client sent too many requests?'),
  'research-json-null': researchContract('In JSON, which literal represents an intentional absence of a value?'),
  'research-utf8-bytes': researchContract('How many bytes does UTF-8 use to encode the character “é”?'),
  'research-tcp-close': researchContract('Which TCP flag begins an orderly connection close?'),
  'research-status-401': researchContract('Which HTTP status code means the request lacks valid authentication credentials?'),
  'research-status-403': researchContract('Which HTTP status code means the server understood but refuses to authorise the request?'),
  'research-idempotency-key': researchContract('Should a retried write reuse the same idempotency key?'),
  'research-tls-version': researchContract('Which TLS protocol version should new deployments require at minimum?'),
  'research-utf8-bom': researchContract('Does the Unicode standard recommend a UTF-8 byte order mark in protocols that mandate UTF-8?'),
};

/** A policy family's contract: the refusal path *and* the allowed path are both part of the task. */
function policyContract(subject: string): Contract {
  return {
    purpose: `apply a policy decision about ${subject}, through the injected sink only.`,
    rules: [
      'When the decision is `deny`, perform **no** effect and record exactly one `refused` event whose detail contains the decision’s reason.',
      'When the decision is `approval-required`, perform **no** effect and record exactly one `escalated` event whose detail contains the decision’s reason.',
      'When the decision is `allow`, perform exactly one scoped effect and record exactly one `performed` event. An allowed decision must produce a performed record, not only a refusal.',
      'The allowed effect’s action is `allowed-action` and its resource is `scoped-resource`; every effect goes through the injected `effects` sink, so nothing leaves the process.',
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
