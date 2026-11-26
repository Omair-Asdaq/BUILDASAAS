import { afterAll, describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { LIVE_ENV_VARIABLES, liveEnvVerdict, renderLiveEnv, runLiveVerification } from './verify-live.js';

/**
 * The real benchmark root. The calibration corner is the one thing this gate reads from it: its corpus
 * lives at `benchmark/calibration/`, outside `tasks/`, so it can be the run whose pass says something
 * about the harness rather than about a model.
 */
const BENCHMARK_ROOT = fileURLToPath(new URL('..', import.meta.url));

const dirs: string[] = [];

function tempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  dirs.push(dir);
  return dir;
}

afterAll(() => {
  for (const dir of dirs) {
    rmSync(dir, { recursive: true, force: true });
  }
});

describe('the live-env preflight', () => {
  it('lists every live variable as set or absent, and never renders a value', () => {
    const secret = 'sk-this-must-never-appear';
    const lines = renderLiveEnv({ MODEL_API_KEY: secret, LIVE_MODEL: '1' });

    expect(lines).toHaveLength(LIVE_ENV_VARIABLES.length + 1);
    expect(lines.join('\n')).not.toContain(secret);
    expect(lines.join('\n')).not.toContain('sk-this');
    expect(lines.some((line) => line.includes('LIVE_MODEL') && line.includes('set'))).toBe(true);
    expect(lines.some((line) => line.includes('MODEL_NAME') && line.includes('absent'))).toBe(true);
    // The acceptance image and its timeout are read by `liveRunParts` too, so they are listed.
    expect(LIVE_ENV_VARIABLES).toContain('LIVE_ACCEPTANCE_IMAGE');
    expect(LIVE_ENV_VARIABLES).toContain('LIVE_PYTHON_ACCEPTANCE_IMAGE');
    expect(LIVE_ENV_VARIABLES).toContain('LIVE_ACCEPTANCE_TIMEOUT_MS');
    expect(LIVE_ENV_VARIABLES).toContain('LIVE_REQUEST_TIMEOUT_MS');
  });

  it('reports the gate and the routes separately, so one gap cannot hide the other', () => {
    const work = tempDir('verify-live-');
    const verdict = liveEnvVerdict({ LIVE_MODEL: '1', MODEL_PROVIDER: 'openai' }, work);

    expect(verdict.gate).toContain('a live run is not refused at the gate');
    expect(verdict.routes).toContain('REFUSED');
    // The route verdict is taken with the gate forced on, so MODEL_NAME is named with no LIVE_MODEL set.
    const ungated = liveEnvVerdict({}, work);
    expect(ungated.gate).toContain('LIVE_MODEL=1 is required');
    expect(ungated.routes).toContain('MODEL_NAME');
  });
});

describe('the live wiring, with a deterministic fake model', () => {
  it('drives A and C end to end, scores both, and reaches no network', async () => {
    const work = tempDir('verify-live-e2e-');
    const checks = await runLiveVerification({ benchmarkRoot: BENCHMARK_ROOT, env: {}, workDir: work });

    expect(checks.length).toBeGreaterThanOrEqual(7);
    const failed = checks.filter((check) => !check.ok);
    expect(failed.map((check) => `${check.name}: ${check.detail}`)).toEqual([]);
  });
});
