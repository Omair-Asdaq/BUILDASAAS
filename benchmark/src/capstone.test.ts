import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import type { Transport } from '@buildasaas/model-gateway';
import type { SandboxRunRequest, SandboxRunResult, SandboxRunner } from '@buildasaas/sandbox';

import { capstoneFakeModel, renderCapstone, runCapstone, type CapstoneResult } from './capstone.js';
import type { LiveRoute } from './live-executor.js';
import { capstoneAttemptHooks, createPassRecorder } from './pass-accounting.js';
import { readPassLedger } from './pass-budget.js';

/** Injected into the live-mode test so no test of this module reaches a Docker daemon. */
class AlwaysZeroRunner implements SandboxRunner {
  readonly requests: SandboxRunRequest[] = [];

  run(request: SandboxRunRequest): Promise<SandboxRunResult> {
    this.requests.push(request);
    return Promise.resolve({ exitCode: 0, stdout: 'ok', stderr: '', timedOut: false, durationMs: 1 });
  }
}

/**
 * The capstone is the one command whose output *is* the deliverable — a timeline — so these tests
 * assert the timeline's content and its labelling, not only that the runs finished. The clock is a
 * ticking one, so an assertion about `atMs` is about ordering rather than about this machine's load.
 */
describe('the capstone: one pass, and who decided what', () => {
  let work: string;

  beforeEach(() => {
    work = mkdtempSync(join(tmpdir(), 'buildasaas-capstone-test-'));
  });

  afterEach(() => {
    rmSync(work, { recursive: true, force: true });
  });

  function tickingClock(): () => number {
    let at = 0;
    return () => {
      at += 1_000;
      return at;
    };
  }

  async function deterministic(): Promise<CapstoneResult> {
    return await runCapstone({ benchmarkRoot: process.cwd(), workDir: work, now: tickingClock() });
  }

  it('defaults to a fake model, spends nothing, and drives the real agent path to a convergence', async () => {
    const result = await deterministic();

    expect(result.live).toBe(false);
    // Nothing was spent. The fake replies have a modelled price, and it is reported as modelled — a
    // modelled number presented as a spend is the mistake this whole harness exists to avoid.
    expect(result.spentUsd).toBe(0);
    expect(result.modelledUsd).toBeGreaterThan(0);
    expect(result.scenarios).toHaveLength(2);
    const [converged, exhausted] = result.scenarios;
    expect(converged?.outcome).toBe('succeeded');
    expect(converged?.reviewerIndependent).toBe(true);
    // C never exhausts. The second scenario is the same path with an exhausted bound, and it is
    // `unresolved` rather than `failed`: a human refused to accept it, which is a decision, not a crash.
    expect(exhausted?.outcome).toBe('unresolved');
    expect(exhausted?.nullReason).toContain('revision bound of 1 exhausted');
  });

  it('names both kinds of decision, and counts them', async () => {
    const result = await deterministic();

    // Every decision the run took was the deterministic authorizer's, and the scripted owner took one.
    expect(result.approvalGated).toBe(1);
    expect(result.policyMade).toBeGreaterThanOrEqual(3);
    const gated = result.entries.filter((entry) => entry.decidedBy === 'approval-gated');
    expect(gated).toHaveLength(1);
    expect(gated[0]?.label).toContain('approval decided by owner@example.test (owner)');
    expect(gated[0]?.outcome).toBe('denied');
    // The raise is recorded too, and by nobody: it is what the path did, not what anyone decided.
    const raised = result.entries.filter((entry) => entry.outcome === 'raised');
    expect(raised).toHaveLength(1);
    expect(raised[0]?.decidedBy).toBeNull();
    expect(raised[0]?.label).toContain('agent_path.revision_exhausted');
  });

  it('shows the refusal branch, rather than asserting it exists', async () => {
    const result = await deterministic();

    const denials = result.entries.filter((entry) => entry.outcome === 'deny');
    expect(denials).toHaveLength(1);
    expect(denials[0]?.label).toContain('probe: deploy production');
    expect(denials[0]?.decidedBy).toBe('policy-made');
  });

  it('orders the timeline, so the raise precedes the human decision that answered it', async () => {
    const result = await deterministic();

    const at = (predicate: (label: string) => boolean): number => {
      const index = result.entries.findIndex((entry) => predicate(entry.label));
      expect(index).toBeGreaterThanOrEqual(0);
      return index;
    };
    expect(at((label) => label.includes('approval raised'))).toBeLessThan(
      at((label) => label.includes('approval decided')),
    );
    expect(at((label) => label === 'stage plan ran')).toBeLessThan(at((label) => label === 'stage test ran'));
    // Every entry is ordered by its own clock, so a reader can read the timeline top to bottom.
    const times = result.entries.map((entry) => entry.atMs);
    expect([...times].sort((a, b) => a - b)).toStrictEqual(times);
  });

  it('renders the timeline and says which mode ran', async () => {
    const result = await deterministic();
    const lines = renderCapstone(result).join('\n');

    expect(lines).toContain('mode: deterministic');
    expect(lines).toContain('policy-made');
    expect(lines).toContain('approval-gated');
    expect(lines).toContain('spend: $0');
    expect(lines).not.toContain('mode: LIVE');
  });

  it('is live only because the caller said so, and then spends the caller’s transport', async () => {
    const seen: string[] = [];
    const route = (model: string, family: string): LiveRoute => ({
      provider: 'openai',
      model,
      family,
      apiKey: 'capstone-test-key-never-sent',
      baseUrl: 'https://capstone-test.invalid',
      inputPerMillion: 1,
      outputPerMillion: 2,
    });

    const result = await runCapstone({
      benchmarkRoot: process.cwd(),
      workDir: work,
      now: tickingClock(),
      execution: {
        mode: 'live',
        transport: capstoneFakeModel(seen),
        routes: { coder: route('capstone-test-coder', 'family-a'), reviewer: route('capstone-test-reviewer', 'family-b') },
        image: 'capstone-test:no-image',
        checks: [{ name: 'check-1', command: ['node', '/opt/acceptance/check.mjs'] }],
        acceptanceCommand: ['node', '/opt/acceptance/run.mjs'],
        // The budget must cover one request's whole `max_tokens` reservation, or the gateway refuses
        // before the first call — which is what a smaller number here measured.
        budget: { maxTokens: 100_000, capUsd: 1 },
        runner: new AlwaysZeroRunner(),
      },
    });

    expect(result.live).toBe(true);
    expect(seen.length).toBeGreaterThan(0);
    expect(seen.every((url) => url.startsWith('https://capstone-test.invalid'))).toBe(true);
    expect(renderCapstone(result).join('\n')).toContain('mode: LIVE');
  });

  it('records one attempt per scenario, and stops before the second when a scenario’s usage is unknown', async () => {
    const ledgerPath = join(work, 'live-pass.json');
    const hooks = capstoneAttemptHooks(createPassRecorder(ledgerPath));
    const began: string[] = [];
    const route = (model: string, family: string): LiveRoute => ({
      provider: 'openai',
      model,
      family,
      apiKey: 'capstone-test-key-never-sent',
      baseUrl: 'https://capstone-test.invalid',
      inputPerMillion: 1,
      outputPerMillion: 2,
    });
    /** A provider that answers and reports **no** usage: the charge is unknown, not zero. */
    const noUsage: Transport = (_url, init) => {
      const prompt = init.body ?? '';
      const content = prompt.includes('You are the implementation agent')
        ? JSON.stringify({ summary: 'no usage', files: [{ path: 'src/added.ts', content: 'export const added: number = 1;\n' }] })
        : prompt.includes('You are the reviewer')
          ? JSON.stringify({ accepted: true, findings: [] })
          : '1. add the file the brief asks for';
      return Promise.resolve({
        ok: true,
        status: 200,
        json: () => Promise.resolve({ choices: [{ message: { content }, finish_reason: 'stop' }] }),
        text: () => Promise.resolve(content),
      });
    };

    await expect(runCapstone({
      benchmarkRoot: process.cwd(),
      workDir: work,
      now: tickingClock(),
      execution: {
        mode: 'live',
        transport: noUsage,
        routes: { coder: route('capstone-test-coder', 'family-a'), reviewer: route('capstone-test-reviewer', 'family-b') },
        image: 'capstone-test:no-image',
        checks: [{ name: 'check-1', command: ['node', '/opt/acceptance/check.mjs'] }],
        acceptanceCommand: ['node', '/opt/acceptance/run.mjs'],
        budget: { maxTokens: 100_000, capUsd: 1 },
        runner: new AlwaysZeroRunner(),
      },
      attempts: {
        begin: (label) => {
          began.push(label);
          hooks.begin(label);
        },
        end: (label, usage) => hooks.end(label, usage),
      },
    })).rejects.toThrow(/unknown provider usage/);

    // The second scenario is never begun: an unknown charge stops the capstone, as it stops a run.
    expect(began).toHaveLength(1);
    const ledger = readPassLedger(ledgerPath);
    expect(ledger).toMatchObject({ runs: 1, unknownUsage: true });
    expect(ledger).not.toHaveProperty('openAttempts');
  });
});
