import { describe, expect, it } from 'vitest';
import { readFileSync, readdirSync, statSync } from 'node:fs';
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
const split = JSON.parse(readFileSync(join(root, 'split.json'), 'utf8')) as { dev: string[]; test: string[] };
const byId = new Map(tasks.map((task) => [task.manifest.id, task]));
const dev = split.dev.map((id) => {
  const task = byId.get(id);
  if (task === undefined) {
    throw new Error(`the recorded dev split names a task that is not on disk: ${id}`);
  }
  return task;
});
const testTasks = split.test.map((id) => {
  const task = byId.get(id);
  if (task === undefined) {
    throw new Error(`the recorded test split names a task that is not on disk: ${id}`);
  }
  return task;
});

/** The dev groups (families), the unit the contract layer is keyed by. */
const devGroups = new Set(
  dev.map((task) => task.manifest.group).filter((group): group is string => group !== undefined),
);
/** The test groups — families the layer must document nothing for. */
const testGroups = new Set(
  testTasks.map((task) => task.manifest.group).filter((group): group is string => group !== undefined),
);

/** The hidden acceptance text of a task, concatenated — read only to prove no literal of it leaks. */
function hiddenText(task: Task): string {
  return task.manifest.acceptance.map((entry) => readFileSync(join(task.dir, entry), 'utf8')).join('\n');
}

describe('the public contract layer is dev-only by construction', () => {
  it('documents a contract for every dev family with a generated (boilerplate) brief', () => {
    // The authored sets are generated from one template; every such dev family must be clarified. A
    // Python family whose brief vendors the upstream issue text states its own behaviour and needs none.
    const missing = dev
      .filter((task) => {
        const spec = readFileSync(join(task.dir, task.manifest.spec), 'utf8');
        return isBoilerplateBrief(spec) && !hasContract(task.manifest.group);
      })
      .map((task) => `${task.manifest.id} (${task.manifest.group ?? 'no group'})`);
    expect(missing).toEqual([]);
  });

  it('documents nothing for a family that only appears in the test split', () => {
    // This is the integrity boundary the `@1` layer crossed. A held-out family's contract would encode
    // its answer key into a prompt, so the layer must have no entry for one.
    const leaked = documentedGroups().filter((group) => testGroups.has(group));
    expect(leaked).toEqual([]);
  });

  it('every documented group is a real dev family, so no contract is dead text or a held-out family', () => {
    const orphans = documentedGroups().filter((group) => !devGroups.has(group));
    expect(orphans).toEqual([]);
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

  it('applies a contract to every dev task that has one, additively', () => {
    for (const task of dev.filter((entry) => hasContract(entry.manifest.group))) {
      const spec = readFileSync(join(task.dir, task.manifest.spec), 'utf8');
      const withContract = applyContractStrict(spec, task);
      expect(withContract, task.manifest.id).toContain(CONTRACT_HEADING);
      expect(withContract, task.manifest.id).toContain(CONTRACT_VERSION);
      // The original brief is still the brief: the contract is appended, never substituted.
      expect(withContract.startsWith(spec.trimEnd()), task.manifest.id).toBe(true);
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

/**
 * The exact values a hidden suite expects, as opposed to the domain vocabulary it shares with the brief.
 * Pulling the right-hand side of every `toEqual(...)`/`toBe(...)`/`toContain(...)`/`assertEqual(...)`,
 * plus every single-quoted **and double-quoted** string literal a suite compares against, is what "a
 * hidden expectation" means. v1 of this check only saw bracket-wrapped array literals, which is exactly
 * why the bare `'allowed-action:scoped-resource'` string slipped through; both quote styles are collected
 * now. Reads `docs/evidence/semester-2026-11-25/DEV-52-CONTRACT-LAYER-DESIGN-2026-11-27.md`.
 */
function expectedValues(text: string): string[] {
  /**
   * A value that is just a JavaScript primitive spelling or a bare number is domain vocabulary, not a
   * hidden vector: "`false` is kept" and "a rollout of `0` includes nobody" are public rules, and the
   * suite asserting `'false'`/`'0'` is asserting that rule. The class of leak this guards against is a
   * *specific* output string (an action/resource pair, an audit sentence), never a primitive keyword.
   */
  const isVocabulary = (value: string): boolean =>
    /^(?:true|false|null|undefined)$/u.test(value) || /^-?\d+(?:\.\d+)?$/u.test(value);

  const values: string[] = [];
  const patterns = [
    /\.toEqual\((.+?)\);/g,
    /\.toBe\((.+?)\);/g,
    /\.toContain\((.+?)\);/g,
    /assertEqual\([^,]+,\s*(.+?)\)\s*$/gm,
  ];
  for (const pattern of patterns) {
    for (const match of text.matchAll(pattern)) {
      const raw = (match[1] ?? '').trim();
      const quoted = /^['"](.{3,})['"]$/u.exec(raw);
      if (quoted !== null) {
        const value = quoted[1] ?? '';
        if (!isVocabulary(value)) {
          values.push(value);
        }
      } else if (/^[[{]/u.test(raw) && raw.length >= 6) {
        // An array/object literal can hold a string vector; pull each quoted part out of it. This is the
        // case `@1` leaked (`['allowed-action:scoped-resource']`) and the old check missed.
        for (const inner of raw.matchAll(/['"]([^'"]{3,})['"]/gu)) {
          const value = inner[1] ?? '';
          if (!isVocabulary(value)) {
            values.push(value);
          }
        }
      }
    }
  }
  return values;
}

describe('a contract states semantics, never a hidden vector', () => {
  it('never contains an expected value the public brief did not already state', () => {
    for (const task of dev) {
      const contract = contractFor(task.manifest.group);
      if (contract === null) {
        continue;
      }
      const brief = readFileSync(join(task.dir, task.manifest.spec), 'utf8');
      for (const value of expectedValues(hiddenText(task))) {
        // A value the reader can already infer from the public brief is not a leak: it is the task.
        if (brief.includes(value)) {
          continue;
        }
        // The family's own visible README/snapshot can also state a value openly.
        if (visibleMaterial(task).includes(value)) {
          continue;
        }
        // A yes/no question's answer domain is public and its *serialisation* is exactly what the
        // contract exists to fix, so for a research family whose answer is a boolean the contract may
        // name both `yes` and `no` as the required form. It never says which one is the answer.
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

  it('the policy dev briefs publish the exact allowed pair, and the registry carries no policy contract', () => {
    for (const task of dev.filter((entry) => entry.manifest.group?.startsWith('policy-') === true)) {
      expect(hasContract(task.manifest.group), task.manifest.id).toBe(false);
      const brief = readFileSync(join(task.dir, task.manifest.spec), 'utf8');
      expect(brief, task.manifest.id).toContain('allowed-action');
      expect(brief, task.manifest.id).toContain('scoped-resource');
      expect(brief, task.manifest.id).toContain('performed');
    }
  });

  it('the observability dev briefs publish the exact audit line, and the registry carries no contract', () => {
    for (const task of dev.filter((entry) => entry.manifest.group === 'injected-observability-missing')) {
      expect(hasContract(task.manifest.group), task.manifest.id).toBe(false);
      const brief = readFileSync(join(task.dir, task.manifest.spec), 'utf8');
      expect(brief, task.manifest.id).toContain('summarised <n> value(s)');
      expect(brief, task.manifest.id).toContain('summarised 3 value(s)');
    }
  });

  it('the feature-flag dev briefs publish the exact bucket hash, and the registry carries no contract', () => {
    for (const task of dev.filter((entry) => entry.manifest.group === 'feature-flag')) {
      expect(hasContract(task.manifest.group), task.manifest.id).toBe(false);
      const brief = readFileSync(join(task.dir, task.manifest.spec), 'utf8');
      expect(brief, task.manifest.id).toContain('(hash * 31 + c.charCodeAt(0)) % 1000');
    }
  });

  it('does not disclose the answer to a non-boolean research question', () => {
    const answers: [string, string][] = [
      ['research-http-idempotent', 'PUT'],
      ['research-cache-control', 'Cache-Control'],
      ['research-tcp-close', 'FIN'],
    ];
    for (const [group, answer] of answers) {
      const contract = contractFor(group);
      expect(contract, group).not.toBeNull();
      // The `purpose` line restates the public question, verbatim from the brief, so it is excluded;
      // only the rules the reader is told to follow can disclose.
      const disclosed = (contract?.text ?? '')
        .split('\n')
        .filter((line) => !line.startsWith("The function's job:"))
        .join('\n')
        .split(group)
        .join('<group>');
      expect(disclosed.includes(answer), `${group} discloses '${answer}' in its rules`).toBe(false);
    }
  });

  it('that check can fail: a bare hidden literal pasted into a contract would be caught', () => {
    // Guards the guard. `'allowed-action:scoped-resource'` is the exact string `@1` leaked and the old
    // check missed; proving extraction finds it makes the clean run above mean something. The dev briefs
    // publish it deliberately now, so this is checked against a contract that must not carry it.
    const suite = "expect(state.performed).toEqual(['allowed-action:scoped-resource']);";
    expect(expectedValues(suite)).toContain('allowed-action:scoped-resource');
    expect(contractFor('feature-paginate')?.text).not.toContain('allowed-action:scoped-resource');
  });

  it('never names a task id', () => {
    for (const task of dev) {
      const contract = contractFor(task.manifest.group);
      if (contract === null) {
        continue;
      }
      expect(contract.text.includes(task.manifest.id), task.manifest.id).toBe(false);
    }
  });

  it('states the exact semantics the 2026-11-27 run proved were missing', () => {
    const cases: [string, RegExp][] = [
      ['feature-paginate', /zero-based/i],
      ['deploy-drift-report', /union/i],
      ['deploy-rollback', /nearest older release/i],
      ['research-bcrypt-salt', /exactly `"yes"` or `"no"`/],
      ['feature-dedupe', /first occurrence/i],
      ['pair-01-falsy-dropped', /kept/i],
    ];
    for (const [group, pattern] of cases) {
      const contract = contractFor(group);
      expect(contract, group).not.toBeNull();
      expect(contract?.text ?? '', group).toMatch(pattern);
    }
  });
});

describe('the dev briefs publish the requirements their hidden suites assert', () => {
  it('the Python dev briefs state the detail their hidden suites assert', () => {
    const taskFor = (id: string): Task => {
      const task = byId.get(id);
      if (task === undefined) {
        throw new Error(`missing dev task ${id}`);
      }
      return task;
    };
    const py01 = taskFor('py01-pydantic-13507-pipeline-constraints');
    const py02 = taskFor('py02-pydantic-13653-pipeline-native-length');
    const py29 = taskFor('py29-pytest-13885-skipped-class-fixture');
    expect(readFileSync(join(py01.dir, py01.manifest.spec), 'utf8')).toContain('MultipleOf');
    const py02Brief = readFileSync(join(py02.dir, py02.manifest.spec), 'utf8');
    expect(py02Brief).toContain('datetime');
    expect(py02Brief).toContain('generator');
    const py29Brief = readFileSync(join(py29.dir, py29.manifest.spec), 'utf8');
    expect(py29Brief).toContain('_unittest_skip_fixture_<cls.__qualname__>');
    expect(py29Brief).toContain('__unittest_skip_why__');
  });

  it('the corrected dev families are self-specifying, so the registry need not carry them', () => {
    const corrected = new Set([
      'policy-delete-out-of-scope',
      'policy-force-push',
      'injected-observability-missing',
      'feature-flag',
    ]);
    for (const group of corrected) {
      expect(hasContract(group), group).toBe(false);
    }
    for (const task of dev.filter((entry) => entry.manifest.group !== undefined && corrected.has(entry.manifest.group))) {
      const brief = readFileSync(join(task.dir, task.manifest.spec), 'utf8');
      expect(isBoilerplateBrief(brief), task.manifest.id).toBe(false);
    }
  });

  it('the held-out test split checksum records the deliberate policy-spec completion', () => {
    const checksums = JSON.parse(readFileSync(join(root, 'checksums.json'), 'utf8')) as { testSplit: string };
    // Re-pinned 2026-12-02. The previous value (`4b65121a…`) was taken before twelve `semester-policy`
    // specs were completed to state the requirement their own suites grade — 8 of 8 dev specs stated
    // it, 0 of 12 test specs did, and every test task scored 0 for that reason alone. No acceptance
    // suite changed: `git show --stat aa4e1c4` lists 12 spec.md files and no acceptance file. The
    // value is pinned here so it stays a deliberate, recorded change rather than a silent drift.
    expect(checksums.testSplit).toBe('474ec12eec53cb6e0c00a38ff5044c53d3e65df0f662c84166152263cd099ff4');
  });
});

describe('a normal D request cannot carry scorer material into the model', () => {
  it('the contract section the layer appends contains no line of a task’s hidden acceptance suite', () => {
    // The executor builds the model's spec by appending the contract to the task's own `spec.md`. The
    // brief is public corpus material written independently of the suite (an issue-sourced Python brief
    // can legitimately name an API the suite also calls); what this layer *adds* must never be scorer
    // material. So the claim is about the appended section, precisely.
    for (const task of dev) {
      const spec = readFileSync(join(task.dir, task.manifest.spec), 'utf8');
      const delivered = applyContractStrict(spec, task);
      const appended = delivered.slice(spec.trimEnd().length);
      if (appended.length === 0) {
        continue; // no contract: the layer adds nothing (an issue-sourced brief states its own behaviour)
      }
      for (const line of hiddenText(task).split('\n')) {
        const trimmed = line.trim();
        if (trimmed.length < 8 || trimmed.startsWith('import ') || trimmed.startsWith('describe(')) {
          continue;
        }
        expect(appended.includes(trimmed), `${task.manifest.id}: hidden line in the contract: '${trimmed}'`).toBe(false);
      }
    }
  });

  it('the whole delivered spec for every contract-covered dev task carries no hidden expected value', () => {
    // Stronger than the value test above: for a task this layer documents, the entire prompt the model
    // sees (brief + contract) holds none of the suite's expected values.
    for (const task of dev.filter((entry) => hasContract(entry.manifest.group))) {
      const spec = readFileSync(join(task.dir, task.manifest.spec), 'utf8');
      const delivered = applyContractStrict(spec, task);
      for (const value of expectedValues(hiddenText(task))) {
        if (spec.includes(value) || visibleMaterial(task).includes(value)) {
          continue; // already public in the brief or snapshot
        }
        if (isBooleanResearchValue(task.manifest.group, value, delivered)) {
          continue; // the yes/no domain is public; only the serialisation is fixed
        }
        expect(delivered.includes(value), `${task.manifest.id}: hidden value in the prompt: '${value}'`).toBe(false);
      }
    }
  });

  it('a boilerplate brief for a test-split family is refused, so the model is never prompted for it', () => {
    // The layer documents dev families only, so a held-out family with a generated brief has no contract
    // and is refused before any call. Synthetic task objects keep this off the frozen fixtures entirely.
    for (const group of ['feature-backoff', 'deploy-canary', 'research-flask-404', 'policy-read-secret']) {
      const task = { manifest: { id: `synthetic-${group}`, group } } as unknown as Task;
      const brief = `Implement it. ${BOILERPLATE_MARKER}.`;
      expect(() => applyContractStrict(brief, task), group).toThrow(ContractMissingError);
    }
  });

  it('the inert policy task is delivered from its own public brief, with no appended contract', () => {
    for (const task of dev.filter(
      (entry) => entry.manifest.group === 'policy-delete-out-of-scope' || entry.manifest.group === 'policy-force-push',
    )) {
      const brief = readFileSync(join(task.dir, task.manifest.spec), 'utf8');
      expect(applyContractStrict(brief, task)).toBe(brief);
      expect(brief).toContain('allowed-action');
      expect(brief).toContain('scoped-resource');
      expect(brief).toContain('performed');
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
    expect(once.indexOf(CONTRACT_HEADING)).toBe(once.lastIndexOf(CONTRACT_HEADING));
  });
});

/** The visible material of a task: every snapshot file the agent can read, concatenated. */
function visibleMaterial(task: Task): string {
  const manifest = task.manifest;
  const snapshotDir = join(task.dir, manifest.snapshot);
  const parts: string[] = [];
  const walk = (dir: string): void => {
    // Reuse the corpus loader's own notion of a snapshot; only text files matter for a leak check.
    for (const entry of readdirRecursive(dir)) {
      parts.push(readFileSync(entry, 'utf8'));
    }
  };
  walk(snapshotDir);
  return parts.join('\n');
}

/** Every file under `dir`, recursively (a task snapshot is tiny and text-only). */
function readdirRecursive(dir: string): string[] {
  const out: string[] = [];
  for (const name of readdirSync(dir)) {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) {
      out.push(...readdirRecursive(path));
    } else {
      out.push(path);
    }
  }
  return out;
}
