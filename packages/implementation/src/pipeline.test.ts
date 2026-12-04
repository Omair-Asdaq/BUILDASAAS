import { describe, expect, it } from 'vitest';
import {
  SCREEN_STATES,
  ImplementationPipeline,
  deterministicImplementation,
  docsMatchCode,
  iacAppliesInSandbox,
  installIsReproducible,
} from './index.js';
import type { ImplementationArtifacts } from './index.js';

const input = {
  productId: 'concept-opp-1',
  componentIds: ['comp:api', 'comp:worker', 'comp:ui', 'comp:db'],
  requirementIds: ['req-1', 'nfr-1'],
};

describe('implementation pipeline', () => {
  it('generates a complete implementation plan whose gate passes', async () => {
    const { plan, gate } = await new ImplementationPipeline().run(input);
    expect(gate).toEqual({
      repoBuilds: true,
      reproducibleInstall: true,
      endpointsPassContract: true,
      a11yChecksPass: true,
      migrationsUpDownVerified: true,
      iacAppliesInSandbox: true,
      docsMatchCode: true,
      oneCommandUp: true,
    });
    expect(plan.repo.layout).toContain('apps/api');
    expect(plan.dependencies.envSchema).toContain('DATABASE_URL');
  });

  it('covers every ROADMAP 5.x area', async () => {
    const { plan } = await new ImplementationPipeline().run(input);
    expect(plan.backend.length).toBeGreaterThanOrEqual(3);
    expect(plan.frontend).toHaveLength(3);
    expect(plan.migrations.length).toBeGreaterThanOrEqual(2);
    expect(plan.opsScripts.length).toBeGreaterThan(0);
    expect(plan.iac.map((asset) => asset.kind)).toEqual(['dockerfile', 'manifest', 'infra']);
    expect(plan.docs.map((doc) => doc.kind)).toEqual(['readme', 'api', 'runbook']);
    expect(plan.localDev.services).toEqual(['postgres', 'redis']);
  });

  it('gives every page all four states', async () => {
    const { plan } = await new ImplementationPipeline().run(input);
    for (const page of plan.frontend) {
      expect(page.states).toEqual([...SCREEN_STATES]);
    }
  });

  it('provides reversible migrations', async () => {
    const { plan } = await new ImplementationPipeline().run(input);
    for (const migration of plan.migrations) {
      expect(migration.up.length).toBeGreaterThan(0);
      expect(migration.down.length).toBeGreaterThan(0);
    }
  });

  it('fails the install gate when a version is not pinned or the lockfile is not committed', async () => {
    const { plan } = await new ImplementationPipeline().run(input);
    expect(installIsReproducible(plan)).toBe(true);

    // A range resolves differently on the next install; a lockfile nobody commits is no lock.
    expect(
      installIsReproducible({
        ...plan,
        dependencies: { ...plan.dependencies, pinned: ['typescript@^5.7.0', 'node@latest'] },
      }),
    ).toBe(false);
    expect(
      installIsReproducible({ ...plan, repo: { ...plan.repo, scaffoldFiles: ['tsconfig.json'] } }),
    ).toBe(false);
  });

  it('fails the sandbox gate when an IaC asset was never applied', async () => {
    const { plan } = await new ImplementationPipeline().run(input);
    expect(iacAppliesInSandbox(plan)).toBe(true);

    expect(
      iacAppliesInSandbox({
        ...plan,
        sandbox: plan.sandbox.map((run) => ({ ...run, applied: false })),
      }),
    ).toBe(false);
    // An asset the run never touched is not "applies in the sandbox" either.
    expect(iacAppliesInSandbox({ ...plan, sandbox: plan.sandbox.slice(1) })).toBe(false);
  });

  it('fails the docs gate when a doc describes something the plan does not contain', async () => {
    const { plan } = await new ImplementationPipeline().run(input);
    expect(docsMatchCode(plan)).toBe(true);

    expect(
      docsMatchCode({
        ...plan,
        docs: [{ id: 'docs:ghost', kind: 'api', path: 'docs/ghost.md', covers: ['ep:missing'] }],
      }),
    ).toBe(false);
    expect(docsMatchCode({ ...plan, docs: plan.docs.map((doc) => ({ ...doc, covers: [] })) })).toBe(
      false,
    );
  });

  it('is reproducible', async () => {
    const first = await new ImplementationPipeline().run(input);
    const second = await new ImplementationPipeline().run(input);
    expect(first.plan).toEqual(second.plan);
  });

  it('fails the gate when an analyst reports IaC that did not apply', async () => {
    // The gate must judge the sandbox *results* it was handed. Before the seam the pipeline invented
    // `applied: true` for every asset and then read that same array back, so this could not fail.
    const base = deterministicImplementation(input);
    const unapplied: ImplementationArtifacts = {
      ...base,
      sandbox: base.sandbox.map((run) => ({ ...run, applied: false })),
    };
    const { gate, plan } = await new ImplementationPipeline({ analyst: () => unapplied }).run(
      input,
    );
    expect(gate.iacAppliesInSandbox).toBe(false);
    expect(plan.sandbox.every((run) => !run.applied)).toBe(true);
  });

  it('fails the gate when an analyst leaves a page without its states', async () => {
    const base = deterministicImplementation(input);
    const { gate } = await new ImplementationPipeline({
      analyst: () => ({
        ...base,
        frontend: base.frontend.map((page) => ({ ...page, states: ['success'] })),
      }),
    }).run(input);
    expect(gate.a11yChecksPass).toBe(false);
  });

  it('fails the gate when an analyst pins versions as ranges', async () => {
    const base = deterministicImplementation(input);
    const { gate } = await new ImplementationPipeline({
      analyst: () =>
        Promise.resolve({ ...base, dependencies: { ...base.dependencies, pinned: ['node@latest'] } }),
    }).run(input);
    expect(gate.reproducibleInstall).toBe(false);
  });
});
