import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { afterAll, describe, expect, it } from 'vitest';

/**
 * The acceptance image must match the committed acceptance source, and the checker must discriminate
 * ordinary TypeScript. `acceptance-image-verify.mjs` is the gate; it needs Docker, so it is skipped here
 * when the daemon or the image is absent. The source identity it computes is checked for every file so a
 * stale tag cannot be mistaken for the shipped checker.
 */
const BENCHMARK_ROOT = fileURLToPath(new URL('..', import.meta.url));
const SCRIPT = resolve(BENCHMARK_ROOT, 'semester', 'acceptance-image-verify.mjs');
const dirs: string[] = [];
afterAll(() => {
  for (const dir of dirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

function daemonUp(): boolean {
  return spawnSync('docker', ['version', '--format', '{{.Server.Version}}'], { encoding: 'utf8' }).status === 0;
}

function imagePresent(ref: string): boolean {
  return spawnSync('docker', ['image', 'inspect', ref], { encoding: 'utf8' }).status === 0;
}

const IMAGE = process.env.ACCEPTANCE_IMAGE ?? 'buildasaas-acceptance:2-f4f83541';
const runnable = daemonUp() && imagePresent(IMAGE) && existsSync(join(BENCHMARK_ROOT, 'acceptance', 'check.mjs'));

function runVerify(ref: string): { status: number | null; artifact: unknown; stdout: string } {
  const dir = mkdtempSync(join(tmpdir(), 'acceptance-verify-'));
  dirs.push(dir);
  const out = join(dir, 'acceptance.json');
  const result = spawnSync(process.execPath, [SCRIPT, '--image', ref], {
    cwd: BENCHMARK_ROOT,
    encoding: 'utf8',
    env: { ...process.env, ACCEPTANCE_VERIFY_OUT: out },
  });
  return {
    status: result.status,
    stdout: `${result.stdout ?? ''}${result.stderr ?? ''}`,
    artifact: existsSync(out) ? JSON.parse(readFileSync(out, 'utf8')) : null,
  };
}

describe('the acceptance image matches the committed checker', () => {
  it.skipIf(!runnable)(`${IMAGE} matches every committed acceptance file and discriminates TypeScript`, () => {
    const { status, stdout, artifact } = runVerify(IMAGE);
    expect(status, stdout).toBe(0);
    const report = artifact as {
      ok: boolean;
      source: { sourceHash: string; files: Record<string, string> };
      imageContent: Record<string, string | null>;
      matchesCommittedSource: Record<string, boolean>;
      behaviour: { valid: { exit: number }; invalid: { exit: number }; empty: { exit: number } };
      variables: Record<string, string>;
    };
    expect(report.ok).toBe(true);
    // Every entry point in the image equals the committed file, by hash.
    for (const name of ['check.mjs', 'suite.mjs', 'run.mjs']) {
      expect(report.matchesCommittedSource[name], name).toBe(true);
      expect(report.imageContent[name]).toBe(report.source.files[name]);
    }
    // The three behaviours the sandbox depends on.
    expect(report.behaviour.valid.exit).toBe(0);
    expect(report.behaviour.invalid.exit).toBe(2);
    expect(report.behaviour.empty.exit).toBe(2);
    // The exact variables a live run reads are named.
    expect(Object.keys(report.variables)).toEqual(
      expect.arrayContaining([
        'LIVE_AGENT_IMAGE',
        'LIVE_ACCEPTANCE_IMAGE',
        'LIVE_PYTHON_ACCEPTANCE_IMAGE',
        'LIVE_AGENT_CHECKS',
        'LIVE_ACCEPTANCE_COMMAND',
      ]),
    );
  });

  it.skipIf(!runnable || !imagePresent('buildasaas-acceptance:2'))(
    'refuses the stale historical tag, proving the gate can fail',
    () => {
      // `:2` predates commit 5858a27; its checker is the old hard-coded-path one. A gate that cannot fail
      // is not a gate, so this asserts it does.
      const { status, stdout, artifact } = runVerify('buildasaas-acceptance:2');
      expect(status, stdout).toBe(1);
      const report = artifact as { ok: boolean; problems: string[]; matchesCommittedSource: Record<string, boolean> };
      expect(report.ok).toBe(false);
      expect(report.matchesCommittedSource['check.mjs']).toBe(false);
      expect(report.problems.join(' ')).toMatch(/the image is stale/u);
    },
  );
});
