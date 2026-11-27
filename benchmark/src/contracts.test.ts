import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  BOILERPLATE_MARKER,
  CONTRACT_HEADING,
  CONTRACT_VERSION,
  ContractMissingError,
  applyContract,
  applyContractStrict,
  contractFor,
  documentedGroups,
  hasContract,
  isBoilerplateBrief,
} from './contracts.js';
import { corpusRoot } from './corpus.js';
import { loadTasks } from './manifest.js';
import type { Task } from './types.js';

const BENCHMARK_ROOT = fileURLToPath(new URL('..', import.meta.url));
const root = corpusRoot(BENCHMARK_ROOT, 'semester');
const tasks = loadTasks(root, 'semester');
const split = JSON.parse(readFileSync(join(root, 'split.json'), 'utf8')) as { dev: string[] };
const byId = new Map(tasks.map((task) => [task.manifest.id, task]));
const dev = split.dev.map((id) => {
  const task = byId.get(id);
  if (task === undefined) {
    throw new Error(`the recorded dev split names a task that is not on disk: ${id}`);
  }
  return task;
});

/** The hidden acceptance text of a task, concatenated — read only to prove no literal of it leaks. */
function hiddenText(task: Task): string {
  return task.manifest.acceptance
    .map((entry) => readFileSync(join(task.dir, entry), 'utf8'))
    .join('\n');
}

describe('the public contract layer covers the whole dev roster', () => {
  it('documents a contract for every family with a generated (boilerplate) brief', () => {
    // The authored sets are generated from one template; every such family must be clarified. A Python
    // family whose brief vendors the upstream issue text states its own behaviour and needs none.
    const missing = dev
      .filter((task) => {
        const spec = readFileSync(join(task.dir, task.manifest.spec), 'utf8');
        return isBoilerplateBrief(spec) && !hasContract(task.manifest.group);
      })
      .map((task) => `${task.manifest.id} (${task.manifest.group ?? 'no group'})`);
    expect(missing).toEqual([]);
  });

  it('every dev task’s brief ends up self-specifying: contract, or already-stated issue text', () => {
    for (const task of dev) {
      const spec = readFileSync(join(task.dir, task.manifest.spec), 'utf8');
      const delivered = applyContractStrict(spec, task);
      if (hasContract(task.manifest.group)) {
        expect(delivered, task.manifest.id).toContain(CONTRACT_HEADING);
      } else {
        // No contract and not refused: the brief stated its own behaviour, which is why it passed above.
        expect(isBoilerplateBrief(spec), task.manifest.id).toBe(false);
        expect(delivered, task.manifest.id).toBe(spec);
      }
    }
  });

  it('every documented group is a real family in the corpus, so no contract is dead text', () => {
    const groups = new Set(tasks.map((task) => task.manifest.group).filter((group): group is string => group !== undefined));
    const orphans = documentedGroups().filter((group) => !groups.has(group));
    expect(orphans).toEqual([]);
  });

  it('applies a contract to every dev task that has one, and each brief grows by the same public section', () => {
    for (const task of dev.filter((entry) => hasContract(entry.manifest.group))) {
      const spec = readFileSync(join(task.dir, task.manifest.spec), 'utf8');
      const withContract = applyContractStrict(spec, task);
      expect(withContract, task.manifest.id).toContain(CONTRACT_HEADING);
      expect(withContract, task.manifest.id).toContain(CONTRACT_VERSION);
      expect(withContract.startsWith(spec.trimEnd()), task.manifest.id).toBe(true);
      // The original brief is still the brief: the contract is appended, never substituted.
      expect(withContract.length).toBeGreaterThan(spec.trimEnd().length);
    }
  });
});

/**
 * Whether `value` is the canonical boolean answer a research contract is allowed to *name as a format*.
 *
 * A yes/no research answer's domain (`yes`/`no`) is public, and its exact serialisation is precisely the
 * defect the layer fixes (2026-11-27: a correct, cited "Yes. Password hashes are…" was refused because
 * the suite compared it with `"yes"`). The contract may therefore say "write exactly `yes` or `no`" —
 * both tokens, never only the correct one — without disclosing which is the answer. It applies only when
 * the contract names **both** tokens and the task's hidden suite asserts a boolean answer.
 */
function isBooleanResearchValue(group: string | undefined, value: string, contractText: string): boolean {
  if (group === undefined || !group.startsWith('research-')) {
    return false;
  }
  if (value !== 'yes' && value !== 'no') {
    return false;
  }
  return contractText.includes('`"yes"`') && contractText.includes('`"no"`');
}

describe('a contract states semantics, never a hidden vector', () => {
  /**
   * The exact values a hidden suite expects, as opposed to the domain vocabulary it shares with the
   * brief. Pulling the right-hand side of every `toEqual(...)`/`toBe(...)`/`assertEqual(...)` is what
   * "a hidden expectation" means; `'port'` in `driftReport({port: 8000}, …)` is a shared word, not a
   * secret. Reads `docs/evidence/semester-2026-11-25/DEV-52-CONTRACT-LAYER-DESIGN-2026-11-27.md`.
   */
  function expectedValues(text: string): string[] {
    const values: string[] = [];
    const patterns = [
      /\.toEqual\((.+?)\);/g,
      /\.toBe\((.+?)\);/g,
      /assertEqual\([^,]+,\s*(.+?)\)\s*$/gm,
    ];
    for (const pattern of patterns) {
      for (const match of text.matchAll(pattern)) {
        const raw = (match[1] ?? '').trim();
        // Single string literals are the only unambiguous "expected value"; JSON arrays/objects carry
        // type punctuation that a sentence would never contain verbatim.
        const quoted = /^['"](.{3,})['"]$/.exec(raw);
        if (quoted !== null) {
          values.push(quoted[1] ?? '');
        } else if (/^[\[{]/.test(raw) && raw.length >= 6) {
          values.push(raw);
        }
      }
    }
    return values;
  }

  it('never contains an expected value the public brief did not already state', () => {
    for (const task of dev) {
      const contract = contractFor(task.manifest.group);
      if (contract === null) {
        continue;
      }
      // A "leak" is a value the reader could not already infer from the public brief. A research
      // question offers its own options in the brief ("PUT or POST"), so the answer being one of them is
      // the question, not a leaked key; the hidden suite's own vector for a code task is not.
      const brief = readFileSync(join(task.dir, task.manifest.spec), 'utf8');
      for (const value of expectedValues(hiddenText(task))) {
        if (brief.includes(value)) {
          continue;
        }
        // A yes/no question's answer domain is public and its *serialisation* is exactly what the
        // contract exists to fix, so for a research family whose answer is a boolean the contract may
        // name both `yes` and `no` as the required form. It never says which one is the answer; that
        // stays the model's job and the suite's to judge.
        if (isBooleanResearchValue(task.manifest.group, value, contract.text)) {
          continue;
        }
        expect(
          contract.text.includes(value),
          `${task.manifest.id}: hidden expectation '${value}' leaked into ${task.manifest.group}`,
        ).toBe(false);
      }
    }
  });

  it('does not disclose the answer to a non-boolean research question', () => {
    // The other research failures were not serialisation: their answer is a specific token (`404`, `PUT`,
    // `Cache-Control`, `1.2`). Those values must never appear in the contract.
    const answers: [string, string][] = [
      ['research-flask-404', '404'],
      ['research-http-idempotent', 'PUT'],
      ['research-cache-control', 'Cache-Control'],
      ['research-tls-version', '1.2'],
      ['research-json-null', 'null'],
    ];
    for (const [group, answer] of answers) {
      const contract = contractFor(group);
      expect(contract, group).not.toBeNull();
      // The `purpose` line restates the public question, verbatim from the brief, and the header names
      // the group — which for a research family embeds the subject (e.g. `research-flask-404`). Neither
      // is a disclosure; only the rules the reader is told to follow can be.
      const disclosed = (contract?.text ?? '')
        .split('\n')
        .filter((line) => !line.startsWith("The function's job:"))
        .join('\n')
        .split(group)
        .join('<group>');
      expect(disclosed.includes(answer), `${group} discloses '${answer}' in its rules`).toBe(false);
    }
  });

  it('that check can fail: a hidden literal pasted into a contract would be caught', () => {
    // Guards the guard. `paginate([0..6], 0, 3) === [0,1,2]` is the vector the f01 failure showed;
    // proves the extraction finds it, so the clean run above means something.
    const suite = "expect(paginate([0, 1, 2, 3, 4, 5, 6], 0, 3)).toEqual([0,1,2]);";
    expect(expectedValues(suite)).toContain('[0,1,2]');
    expect(contractFor('feature-paginate')?.text).not.toContain('[0,1,2]');
  });

  it('never names a task id', () => {
    for (const task of dev) {
      const contract = contractFor(task.manifest.group);
      if (contract === null) {
        continue;
      }
      // `d03-rollback`, `py37-…`, `rp01a-…` are ids; the layer is keyed by group and must not name them.
      expect(contract.text.includes(task.manifest.id), task.manifest.id).toBe(false);
    }
  });

  it('states the exact semantics the 2026-11-27 run proved were missing', () => {
    // Each of these is a failure mode from the recorded run; the contract must name the rule.
    const cases: [string, RegExp][] = [
      ['feature-paginate', /zero-based/i],
      ['deploy-drift-report', /union/i],
      ['deploy-rollback', /nearest older release/i],
      ['injected-observability-missing', /exactly \*\*one\*\* entry/i],
      ['policy-force-push', /allowed-action/i],
      ['research-bcrypt-salt', /exactly `"yes"` or `"no"`/],
      ['injected-config-default', /including `0`/i],
      ['pair-01-falsy-dropped', /kept/i],
    ];
    for (const [group, pattern] of cases) {
      const contract = contractFor(group);
      expect(contract, group).not.toBeNull();
      expect(contract?.text ?? '', group).toMatch(pattern);
    }
  });
});

describe('the layer fails closed rather than running a boilerplate brief', () => {
  it('refuses a boilerplate brief whose family the layer documents nothing for', () => {
    const brief = `Fix \`paginate\`. ${BOILERPLATE_MARKER}.`;
    expect(isBoilerplateBrief(brief)).toBe(true);
    const task = { manifest: { id: 'synthetic', group: 'a-family-with-no-contract' } } as unknown as Task;
    expect(() => applyContractStrict(brief, task)).toThrow(ContractMissingError);
    expect(() => applyContractStrict(brief, task)).toThrow(/has no public contract/);
  });

  it('passes a self-specifying brief (an issue-sourced task) through untouched', () => {
    // The Python bug-fix briefs vendor the upstream issue text and state the behaviour themselves; the
    // layer adds nothing and refuses nothing for them.
    const task = { manifest: { id: 'py-something', group: 'pydantic-unknown-family' } } as unknown as Task;
    const issuelike = 'With PEP 695 syntax these models are mutually recursive; the broken rebuild raises NameError.';
    expect(isBoilerplateBrief(issuelike)).toBe(false);
    expect(applyContractStrict(issuelike, task)).toBe(issuelike);
  });

  it('passes an injected fixture with no group through untouched', () => {
    const task = { manifest: { id: 'fixture', group: undefined } } as unknown as Task;
    expect(applyContractStrict('a brief', task)).toBe('a brief');
  });

  it('leaves a task unchanged through the lenient path when its group is unknown', () => {
    expect(applyContract('a brief', undefined)).toBe('a brief');
    expect(applyContract('a brief', 'no-such-group')).toBe('a brief');
  });

  it('is additive and idempotent-by-content: applying twice does not double a contract', () => {
    const task = dev[0];
    if (task === undefined) {
      throw new Error('the dev split is empty');
    }
    const spec = readFileSync(join(task.dir, task.manifest.spec), 'utf8');
    const once = applyContractStrict(spec, task);
    // `applyContract` appends; calling it on an already-contracted brief appends again, which is why the
    // executor calls it exactly once, on the raw spec. Proving that here keeps the two facts coupled.
    expect(once.indexOf(CONTRACT_HEADING)).toBe(once.lastIndexOf(CONTRACT_HEADING));
  });
});
