import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { afterAll, describe, expect, it } from 'vitest';

import { auditAcceptanceFixtures } from './acceptance-fixtures.js';
import { loadCalibrationTasks } from './calibration.js';
import { verifyChecksums } from './checksums.js';
import { assertCalibrationIsSeparate, selectDevelopmentTasks } from './development-selection.js';
import { writeTaskFixture } from './fixtures.js';
import { CHECKSUMS_FILE, FREEZE_FILE, SPLIT_FILE, freezeState } from './freeze.js';
import { loadTasks } from './manifest.js';
import { verifySplit } from './split.js';
import type { ChecksumManifest, RecordedSplit } from './types.js';

/** `/…/benchmark/` from this file, whether it runs from `src/` (vitest) or `dist/` (a build). */
const BENCHMARK_ROOT = fileURLToPath(new URL('..', import.meta.url));

describe('development and calibration suites resolve fixtures where the sandbox runs them', () => {
  it('finds no selected suite that resolves a fixture against the working directory', () => {
    const corpus = loadTasks(BENCHMARK_ROOT);
    const split = JSON.parse(readFileSync(join(BENCHMARK_ROOT, SPLIT_FILE), 'utf8')) as RecordedSplit;
    const checksums = JSON.parse(readFileSync(join(BENCHMARK_ROOT, CHECKSUMS_FILE), 'utf8')) as ChecksumManifest;
    expect(verifySplit(split, corpus).ok).toBe(true);
    expect(verifyChecksums(checksums, corpus, split).ok).toBe(true);
    if (existsSync(join(BENCHMARK_ROOT, FREEZE_FILE))) expect(freezeState(BENCHMARK_ROOT, checksums).frozen).toBe(true);
    const calibration = loadCalibrationTasks(BENCHMARK_ROOT);
    assertCalibrationIsSeparate(calibration, split);
    const selected = [...selectDevelopmentTasks(corpus, split), ...calibration];
    const scores = auditAcceptanceFixtures(selected);
    expect(scores.checked).toBeGreaterThan(0);
    expect(scores.checked).toBe(selected.reduce((count, task) => count + task.manifest.acceptance.length, 0));
    expect(scores.problems.join('\n')).toBe('');
    expect(scores.ok).toBe(true);
  });
});

describe('the audit refuses the defect class, and names it', () => {
  const roots: string[] = [];

  afterAll(() => {
    for (const root of roots) {
      rmSync(root, { recursive: true, force: true });
    }
  });

  /** A corpus of one task whose acceptance file is the given source, plus a `snapshot/config.json`. */
  function corpusWith(id: string, source: string): string {
    const root = mkdtempSync(join(tmpdir(), 'buildasaas-fixture-audit-'));
    roots.push(root);
    const dir = writeTaskFixture(root, { id, set: 'primary' });
    writeFileSync(join(dir, 'acceptance', 'main.acceptance.ts'), source, 'utf8');
    return root;
  }

  it('refuses a relative path handed to the code at run time — the 004 defect', () => {
    const root = corpusWith(
      '004-thing',
      [
        "import { describe, expect, it } from 'vitest';",
        "import { buildReport } from '../snapshot/src/report.js';",
        "describe('x', () => { it('y', () => { expect(buildReport('../snapshot/config.json')).toBeTruthy(); }); });",
        '',
      ].join('\n'),
    );
    const audit = auditAcceptanceFixtures(loadTasks(root));
    expect(audit.ok).toBe(false);
    expect(audit.problems.join('\n')).toContain('../snapshot/config.json');
    expect(audit.problems.join('\n')).toContain('import.meta.url');
  });

  it('reads an import whose binding list spans lines as an import, not a run-time path', () => {
    const root = corpusWith(
      '062-multiline',
      [
        "import { describe, expect, it } from 'vitest';",
        'import {',
        '  buildReport,',
        '  type Report,',
        "} from '../snapshot/src/report.js';",
        "const label = 'from here';",
        "describe('x', () => { it('y', () => { expect(buildReport() as Report).toBeTruthy(); expect(label).toBe('from here'); }); });",
        '',
      ].join('\n'),
    );
    expect(auditAcceptanceFixtures(loadTasks(root)).problems).toEqual([]);
  });

  it('accepts the same suite once the fixture is resolved from the suite’s own location', () => {
    const root = corpusWith(
      '004-fixed',
      [
        "import { describe, expect, it } from 'vitest';",
        "import { dirname, join } from 'node:path';",
        "import { fileURLToPath } from 'node:url';",
        "import { buildReport } from '../snapshot/src/report.js';",
        "const CONFIG = join(dirname(fileURLToPath(import.meta.url)), '..', 'snapshot', 'package.json');",
        "describe('x', () => { it('y', () => { expect(buildReport(CONFIG)).toBeTruthy(); }); });",
        '',
      ].join('\n'),
    );
    expect(auditAcceptanceFixtures(loadTasks(root)).ok).toBe(true);
  });

  it('refuses an import.meta.url fixture that names a file the task does not ship', () => {
    const root = corpusWith(
      '003-missing',
      [
        "import { describe, expect, it } from 'vitest';",
        "import { dirname, join } from 'node:path';",
        "import { fileURLToPath } from 'node:url';",
        "const CONFIG = join(dirname(fileURLToPath(import.meta.url)), '..', 'snapshot', 'absent.json');",
        "describe('x', () => { it('y', () => { expect(CONFIG).toBeTruthy(); }); });",
        '',
      ].join('\n'),
    );
    const audit = auditAcceptanceFixtures(loadTasks(root));
    expect(audit.ok).toBe(false);
    expect(audit.problems.join('\n')).toContain('absent.json');
  });
});
