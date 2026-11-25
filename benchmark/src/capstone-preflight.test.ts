import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterAll, describe, expect, it } from 'vitest';

import {
  renderCapstonePreflight,
  runCapstonePreflight,
  type CapstoneRuntime,
} from './capstone-preflight.js';

const dirs: string[] = [];
function work(): string {
  const dir = mkdtempSync(join(tmpdir(), 'buildasaas-capstone-preflight-'));
  dirs.push(dir);
  return dir;
}
afterAll(() => {
  for (const dir of dirs) {
    rmSync(dir, { recursive: true, force: true });
  }
});

function runtime(): CapstoneRuntime {
  return {
    up: () => Promise.resolve(),
    restart: () => Promise.resolve(),
    port: () => Promise.resolve(8080),
    digest: () => Promise.resolve('sha256:fixture-digest'),
    config: (workDir: string) =>
      Promise.resolve(JSON.parse(readFileSync(join(workDir, 'app', 'config.json'), 'utf8')) as unknown),
    down: () => Promise.resolve(),
  };
}

/** The fake health probe reads the configuration the module wrote, so it follows the incident. */
function probeFromConfig(): (port: number, workDir: string) => Promise<boolean> {
  return (port: number, workDir: string) =>
    Promise.resolve(
      (JSON.parse(readFileSync(join(workDir, 'app', 'config.json'), 'utf8')) as { port: number }).port === port,
    );
}

describe('the capstone preflight', () => {
  it('deploys, observes the benign mismatch, repairs, reviews, redeploys, and keeps the real approval pending', async () => {
    const workDir = work();
    const report = await runCapstonePreflight({
      workDir,
      runtime: runtime(),
      healthProbe: probeFromConfig(),
      now: () => 1_000,
    });

    expect(report.ok).toBe(true);
    expect(report.deployed).toBe(true);
    expect(report.failureObserved).toBe(true);
    expect(report.repaired).toBe(true);
    expect(report.reviewerIndependent).toBe(true);
    expect(report.redeployed).toBe(true);
    expect(report.healthyAfterRedeploy).toBe(true);
    expect(report.lessonRetrieved).toBe(true);
    expect(report.lesson?.symptom).toMatch(/unhealthy/);
    expect(report.lesson?.cause).toMatch(/9000/);
    expect(report.lesson?.fix).toMatch(/8080/);
    // The approval is scripted and labelled; the real decision is pending in resumable state.
    expect(report.approval).toBe('scripted-offline-preflight');
    expect(report.realApproval).toBe('pending');
    const state = JSON.parse(readFileSync(join(report.workDir, 'state.json'), 'utf8')) as {
      status: string;
      realApproval: string;
    };
    expect(state).toMatchObject({ status: 'awaiting-approval', realApproval: 'pending' });

    // Every evidence label is explicit, and the timeline names the real service and the fixtures.
    const labels = new Set(report.entries.map((entry) => entry.label));
    expect(labels.has('real')).toBe(true);
    expect(labels.has('fixture')).toBe(true);
    expect(labels.has('pending')).toBe(true);
    expect(renderCapstonePreflight(report).join('\n')).toMatch(/preflight OK/);
  });

  it('does not claim progress when the benign failure is not observed', async () => {
    const workDir = work();
    const report = await runCapstonePreflight({
      workDir,
      runtime: runtime(),
      healthProbe: () => Promise.resolve(true),
    });
    expect(report.deployed).toBe(true);
    expect(report.failureObserved).toBe(false);
    expect(report.ok).toBe(false);
    expect(report.reason).toMatch(/was not observed/);
    expect(report.entries.some((entry) => entry.step === 'repair')).toBe(false);
  });

  it('reports an unhealthy desired release instead of inventing a pass', async () => {
    const workDir = work();
    const report = await runCapstonePreflight({
      workDir,
      runtime: runtime(),
      healthProbe: () => Promise.resolve(false),
    });
    expect(report.deployed).toBe(false);
    expect(report.ok).toBe(false);
    expect(report.reason).toMatch(/desired release did not become healthy/);
    expect(renderCapstonePreflight(report).join('\n')).toMatch(/NOT VERIFIED/);
  });
});
