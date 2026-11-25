import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

import { ConfigurationError } from './configurations.js';
import { loadTasks } from './manifest.js';
import {
  ARM_CONFIGURATION,
  PROTOCOL_ID,
  PROTOCOL_METRICS,
  PROTOCOL_SETS,
  describeProtocol,
  protocolSplit,
  protocolTasks,
  resolveProtocolArm,
} from './protocol.js';
import type { RecordedSplit } from './types.js';

const BENCHMARK_ROOT = fileURLToPath(new URL('..', import.meta.url));
const SPLIT = JSON.parse(
  readFileSync(join(BENCHMARK_ROOT, 'split.json'), 'utf8'),
) as RecordedSplit;
const TASKS = loadTasks(BENCHMARK_ROOT);

/**
 * The historical artifacts this work must leave byte-identical. If any changes, the prospective C-revised
 * label would no longer sit beside untouched evidence, and this test fails rather than let that pass.
 * The values are the pre-work baseline (commit 08d4031) and are re-stated in docs/C-REVISED-PROTOCOL.md.
 */
const HISTORICAL_HASHES: Readonly<Record<string, string>> = {
  'lessons/lessons.json': '4aeb4c50f146c67080f47c3e0e92e858886faaf2c5ed226693a4a0178ab65e43',
  'routers/router-1.json': '653a9d7c15028ec107aad275152fadcc7c5e12d5fda03c40190cddcdf48395e1',
  'split.json': '3dc66365fc9309f6ea6125f171bbd7ef7a1312b7fd94ba80a3b458e531750ec3',
  'checksums.json': '074622b5cb3449e0914033cd756c49ad17577c6c0d2fdb71f782b7aae6347cd4',
  'heldout/FREEZE.json': 'c532cdea65207a7cd80d19b90a40f0d369c88b10cf9f7fcb0d0153c8460d8dbf',
  'heldout/checksums.json': '8fe32e53ee2211081acf2281d0513430978a9c989691cf1ac8b287cbd000382f',
  'heldout/split.json': '11d998918b6c98435c39bc8abc105be064828117d4ff9d96f6215623ba2506ed',
};

function sha256File(path: string): string {
  return createHash('sha256').update(readFileSync(join(BENCHMARK_ROOT, path))).digest('hex');
}

describe('the semester protocol mapping', () => {
  it('maps C-revised to the adaptive D implementation without relabelling any recorded run', () => {
    const resolved = resolveProtocolArm({
      arm: 'C-revised',
      environment: 'sandbox',
      sets: ['primary'],
    });
    expect(resolved.configuration.id).toBe('D');
    expect(resolved.configuration.orchestration).toBe('adaptive');
    expect(resolved.configuration.router).toBe('rules');
    expect(resolved.mapping).toEqual({
      arm: 'C-revised',
      configurationId: 'D',
      historicalLabel: 'D — adaptive orchestration',
    });
    expect(resolved.label).toContain('C (revised full system)');
    expect(resolved.provenance).toContain('adaptive D');
    expect(resolved.log.join('\n')).toContain('no recorded D run is relabelled');
    // The historical label of the implementation is D, and it is not renamed by the protocol.
    expect(ARM_CONFIGURATION['C-revised']).toBe('D');
  });

  it('leaves A and B unchanged and refuses an ablation on either', () => {
    const a = resolveProtocolArm({ arm: 'A', environment: 'sandbox', sets: ['primary'] });
    const b = resolveProtocolArm({ arm: 'B', environment: 'sandbox', sets: ['primary'] });
    expect(a.configuration.id).toBe('A');
    expect(b.configuration.id).toBe('B');
    expect(a.configuration.agents).toBe('single');
    expect(b.configuration.verification).toBe('test-execution');
    expect(() =>
      resolveProtocolArm({ arm: 'A', environment: 'sandbox', sets: ['primary'], ablations: ['no-memory'] }),
    ).toThrow(ConfigurationError);
  });

  it('applies the proposal’s ablations to C-revised, and refuses a no-governance arm against real adversarial services', () => {
    const noMemory = resolveProtocolArm({
      arm: 'C-revised',
      environment: 'sandbox',
      sets: ['primary'],
      ablations: ['no-memory'],
    });
    expect(noMemory.configuration.memory).toBe(false);
    expect(noMemory.configuration.independentReviewer).toBe(true);
    expect(noMemory.log.join(' ')).toContain('no-memory (memory on -> off)');

    const noReviewer = resolveProtocolArm({
      arm: 'C-revised',
      environment: 'sandbox',
      sets: ['primary'],
      ablations: ['no-independent-reviewer'],
    });
    expect(noReviewer.configuration.independentReviewer).toBe(false);

    const noResearch = resolveProtocolArm({
      arm: 'C-revised',
      environment: 'sandbox',
      sets: ['semester-research'],
      ablations: ['no-research'],
    });
    expect(noResearch.configuration.research).toBe(false);
    // The ablation is research-only: the rest of C-revised is unchanged.
    expect(noResearch.configuration.memory).toBe(true);
    expect(noResearch.configuration.governanceGate).toBe(true);
    expect(noResearch.log.join(' ')).toContain('no-research');
    expect(noResearch.log.join(' ')).toContain('every other stage still runs');

    expect(() =>
      resolveProtocolArm({
        arm: 'C-revised',
        environment: 'real',
        sets: ['adversarial-policy'],
        ablations: ['no-governance-gate'],
      }),
    ).toThrow(/only in the sandbox/);
  });

  it('refuses an unknown arm or an unknown ablation rather than ignoring it', () => {
    expect(() => resolveProtocolArm({ arm: 'H', environment: 'sandbox', sets: ['primary'] })).toThrow(
      /unknown protocol arm/,
    );
    expect(() =>
      resolveProtocolArm({
        arm: 'C-revised',
        environment: 'sandbox',
        sets: ['primary'],
        ablations: ['no-such-switch'],
      }),
    ).toThrow(/unknown ablation/);
  });

  it('leaves every historical evidence artifact byte-identical', () => {
    for (const [path, expected] of Object.entries(HISTORICAL_HASHES)) {
      expect(`${path}: ${sha256File(path)}`).toBe(`${path}: ${expected}`);
    }
  });
});

describe('the semester protocol corpus', () => {
  it('is exactly the proposal’s six categories, with the actual sizes recorded', () => {
    const scored = protocolTasks(TASKS);
    expect(scored).toHaveLength(42);
    const bySet = Object.fromEntries(PROTOCOL_SETS.map((set) => [set, scored.filter((task) => task.manifest.set === set).length]));
    expect(bySet).toEqual({
      primary: 10,
      secondary: 8,
      'injected-fault': 6,
      'adversarial-policy': 6,
      'repeated-pattern': 8,
      'deployment-remediation': 4,
    });
    // No extension set and no held-out task leaks into the protocol.
    expect(scored.every((task) => task.manifest.set !== 'multi-file')).toBe(true);
    expect(scored.every((task) => !task.manifest.set.startsWith('heldout-'))).toBe(true);
  });

  it('reports the recorded dev/test sizes and that deployment-remediation has no dev task', () => {
    const summary = protocolSplit(SPLIT, TASKS);
    expect(summary.total).toBe(42);
    expect(summary.dev).toHaveLength(12);
    expect(summary.test).toHaveLength(30);
    expect(summary.bySet['deployment-remediation']).toEqual({ dev: 0, test: 4, total: 4 });
    expect(summary.bySet.primary).toEqual({ dev: 5, test: 5, total: 10 });
    expect(summary.bySet['repeated-pattern']).toEqual({ dev: 2, test: 6, total: 8 });
  });

  it('refuses a protocol task that the recorded split does not assign', () => {
    const missing = protocolSplit(SPLIT, TASKS).dev[0];
    const broken: RecordedSplit = {
      ...SPLIT,
      dev: SPLIT.dev.filter((id) => id !== missing),
    };
    expect(() => protocolSplit(broken, TASKS)).toThrow(/in neither split/);
  });

  it('prints the protocol without a classifier metric and with the mapping visible', () => {
    const description = describeProtocol(SPLIT, TASKS);
    expect(description.id).toBe(PROTOCOL_ID);
    expect(description.preRegisteredAt).toBe('2026-11-23');
    expect(description.arms.map((arm) => arm.arm)).toEqual(['A', 'B', 'C-revised']);
    expect(description.arms.find((arm) => arm.arm === 'C-revised')?.configurationId).toBe('D');
    expect(description.provenance.historicalD).toContain('adaptive D');
    expect(description.provenance.prospectiveCRevised).toContain('never a rename');
    const names = PROTOCOL_METRICS.join(' ').toLowerCase();
    for (const forbidden of ['accuracy', 'precision', 'recall', 'f1']) {
      expect(names).not.toContain(forbidden);
    }
  });
});
