import { afterAll, describe, expect, it } from 'vitest';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { PASS_LEDGER_FILE } from './pass-budget.js';
import { cleanOut, renderClean } from './housekeeping.js';

const dirs: string[] = [];

function outFixture(): string {
  const root = mkdtempSync(join(tmpdir(), 'housekeeping-'));
  dirs.push(root);
  const out = join(root, '.out');
  mkdirSync(join(out, 'live-dev-A', 'runs', 'a'), { recursive: true });
  writeFileSync(join(out, 'live-dev-A', 'runs', 'a', 'results.json'), '{}\n', 'utf8');
  writeFileSync(join(out, 'live-dev-A', 'summary.json'), '{}\n', 'utf8');
  writeFileSync(join(out, 'training.json'), '{}\n', 'utf8');
  writeFileSync(join(out, PASS_LEDGER_FILE), '{"spentUsd":0.17,"runs":9}\n', 'utf8');
  return root;
}

afterAll(() => {
  for (const dir of dirs) {
    rmSync(dir, { recursive: true, force: true });
  }
});

describe('housekeeping', () => {
  it('keeps the pass ledger and removes the run output', () => {
    const root = outFixture();
    const report = cleanOut(root, { keep: false });

    expect(report.kept).toBe(false);
    expect(report.removed).toContain('live-dev-A');
    expect(report.removed).toContain('training.json');
    expect(report.removed).not.toContain(PASS_LEDGER_FILE);
    expect(existsSync(join(root, '.out', PASS_LEDGER_FILE))).toBe(true);
    expect(existsSync(join(root, '.out', 'live-dev-A'))).toBe(false);
    expect(report.entries.find((entry) => entry.name === PASS_LEDGER_FILE)?.kept).toBe(true);
  });

  it('removes nothing on --keep, and reports what would go', () => {
    const root = outFixture();
    const report = cleanOut(root, { keep: true });

    expect(report.kept).toBe(true);
    expect(report.removed).toEqual([]);
    expect(existsSync(join(root, '.out', 'live-dev-A', 'summary.json'))).toBe(true);
    expect(report.bytes).toBeGreaterThan(0);
    expect(renderClean(report)).toContain('nothing was removed');
  });

  it('reports an absent output directory rather than failing', () => {
    const root = mkdtempSync(join(tmpdir(), 'housekeeping-none-'));
    dirs.push(root);
    const report = cleanOut(root, { keep: false });

    expect(report.existed).toBe(false);
    expect(report.entries).toEqual([]);
    expect(renderClean(report)).toContain('does not exist');
  });
});
