import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, describe, expect, it } from 'vitest';

import { runHarnessSelfTest } from './self-test.js';

const BENCHMARK_ROOT = fileURLToPath(new URL('..', import.meta.url));
const roots: string[] = [];

afterAll(() => {
  for (const dir of roots) {
    rmSync(dir, { recursive: true, force: true });
  }
});

describe('the harness self-test', () => {
  it('passes every check against the shipped corpus', async () => {
    const checks = await runHarnessSelfTest({ benchmarkRoot: BENCHMARK_ROOT });
    const failed = checks.filter((check) => !check.ok);
    expect(failed.map((check) => `${check.name}: ${check.detail}`)).toEqual([]);
    expect(checks.length).toBeGreaterThanOrEqual(20);
  });

  it('covers the guard, the ablations, the metrics and a broken fixture', async () => {
    const names = (await runHarnessSelfTest({ benchmarkRoot: BENCHMARK_ROOT })).map((check) => check.name);
    expect(names.join(' ')).toContain('refused without a freeze marker');
    expect(names.join(' ')).toContain("without the owner's confirmation");
    expect(names.join(' ')).toContain('ablation changes the resolved switches');
    expect(names.join(' ')).toContain('metrics compute correctly');
    expect(names.join(' ')).toContain('changed test task invalidates the checksum manifest');
    expect(names.join(' ')).toContain('refuses a trace from the test split');
    expect(names.join(' ')).toContain('reproduces the task directory');
    expect(names.join(' ')).toContain('refuses an independent review with no reviewer route');
  });

  it('fails when the recorded split is missing, instead of passing vacuously', async () => {
    const empty = mkdtempSync(join(tmpdir(), 'buildasaas-self-test-'));
    roots.push(empty);
    const checks = await runHarnessSelfTest({ benchmarkRoot: empty });
    expect(checks).toHaveLength(1);
    expect(checks[0]?.ok).toBe(false);
    expect(checks[0]?.detail).toContain('record');
  });
});
