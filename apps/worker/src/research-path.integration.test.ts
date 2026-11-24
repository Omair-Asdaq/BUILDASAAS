import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import type { ApprovalRecord } from '@buildasaas/approvals';
import {
  MemoryGovernor,
  PostgresApprovalStore,
  PostgresEventLog,
  PostgresKnowledgeStore,
  createPool,
  runMigrations,
} from '@buildasaas/memory';
import { PolicyEngine } from '@buildasaas/policy';
import { Tracer } from '@buildasaas/observability';
import type { ExtractionModel, WebFetcher, WebFetchResult } from '@buildasaas/research';
import type { StageContext } from '@buildasaas/runtime';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import {
  RESEARCH_CONCEPT_STAGE,
  RESEARCH_PLAN_GATE,
  RESEARCH_SCOPE_GATE,
  RESEARCH_SPEC_STAGE,
  ResearchArtifactStore,
  createResearchHandlers,
} from './research-path.js';
import type { ResearchWorkerConfig } from './research-path.js';
import { DurableApprovalHandoff } from './approval-handoff.js';
import { EventLogScopes, briefDigest } from './adopted-scope.js';
import { integrationGate } from './integration.js';

/**
 * The research path against real PostgreSQL: the entry point is the handler a running worker executes,
 * and the persistent results are the **knowledge items** the governor writes and the **adopted scope** the
 * event log records. This proves the rewiring from entry point to persistent store, not just to a fake:
 *
 *   scope (plan approval BEFORE collection) → discover → collect → normalize → score (findings admitted
 *   and recorded as knowledge) → concept → specify (a scope approval, then an adoption recorded on the
 *   hash-chained log and resolvable back only when an approval names that exact brief).
 *
 * The web and model are deterministic fakes (a fake socket would prove nothing about Postgres), but the
 * approval store, event log, knowledge store and scope resolver are the real Postgres-backed ones.
 */
const gate = integrationGate(['DATABASE_URL']);
const runId = `it-research-${String(Date.now())}-${randomUUID().slice(0, 6)}`;
const projectId = `proj-${runId}`;

const PAGES: Record<string, string> = {
  'https://forum.example/invoicing':
    'Freelancers say invoicing is slow and manual.\nChasing late payments takes hours every week.',
  'https://reviews.example/acme':
    'Acme Billing costs $49 per month.\nInvoicing is slow and manual for small teams.',
};

function fetcher(): WebFetcher {
  return {
    fetch: (url: string): Promise<WebFetchResult> => {
      const body = PAGES[url];
      return Promise.resolve(
        body === undefined
          ? { ok: false, status: 0, contentType: '', body: 'robots.txt disallows /: not fetched' }
          : { ok: true, status: 200, contentType: 'text/plain', body },
      );
    },
  };
}

/** The same deterministic extraction fixture the handler tests use: every quote is on its page. */
function model(): ExtractionModel {
  return {
    complete: ({ prompt }) => {
      if (prompt.includes('You group user complaints')) {
        const numbered = [...prompt.matchAll(/^(\d+)\. (.*)$/gm)].map(
          (match) => [Number(match[1]), match[2] ?? ''] as const,
        );
        const same = numbered.filter(([, text]) => /slow and manual/i.test(text)).map(([index]) => index);
        return Promise.resolve({
          text: JSON.stringify({ themes: [{ title: 'Invoicing is slow and manual.', members: same }] }),
        });
      }
      if (prompt.includes('You turn one researched user problem')) {
        return Promise.resolve({
          text: JSON.stringify({
            title: 'Quick invoices',
            users: 'freelancers',
            requirements: [{ text: 'Create an invoice from a saved client in one step.', evidence: [1] }],
            outOfScope: ['payroll'],
          }),
        });
      }
      const records = [];
      if (prompt.toLowerCase().includes('invoicing is slow and manual')) {
        records.push({
          type: 'complaint',
          text: 'Invoicing is slow and manual.',
          quote: 'invoicing is slow and manual',
          confidence: 0.8,
        });
      }
      if (prompt.includes('Chasing late payments')) {
        records.push({
          type: 'complaint',
          text: 'Chasing late payments takes hours.',
          quote: 'Chasing late payments takes hours every week.',
          confidence: 0.7,
        });
      }
      if (prompt.includes('$49')) {
        records.push({
          type: 'price',
          text: 'Acme Billing is $49/month.',
          quote: 'Acme Billing costs $49 per month.',
          confidence: 0.9,
        });
      }
      return Promise.resolve({ text: JSON.stringify({ records }) });
    },
  };
}

const config: ResearchWorkerConfig = {
  maxSources: 12,
  provider: 'auto',
  searchApiKey: null,
  allowSearchFallback: true,
  duckduckgoEnabled: true,
  timeframe: '',
  includeDomains: [],
  excludeDomains: [],
  maxQueries: 8,
  maxRounds: 2,
  perHost: 2,
  artifactsRoot: null,
};

const runParams = {
  goal: 'Find pains in small-business invoicing',
  market: 'invoicing software',
  geography: ['EU'],
  projectId,
  sources: [
    { url: 'https://forum.example/invoicing', category: 'community' },
    { url: 'https://reviews.example/acme', category: 'review' },
  ],
};

function context(stageKey: string): StageContext {
  return { runId, stageKey, params: runParams, span: new Tracer().startTrace(runId).root(stageKey) };
}

describe.skipIf(!gate.enabled)('the research path <-> postgres (entry point to persistent result)', () => {
  let pool!: ReturnType<typeof createPool>;
  let eventLog!: PostgresEventLog;
  let approvals!: PostgresApprovalStore;
  let knowledge!: MemoryGovernor;

  /** Approve, from the operator's seat, whatever the handoff just put in the inbox. */
  let approveInbox: (run: string, gateKey: string) => Promise<void>;

  beforeAll(async () => {
    pool = createPool(process.env.DATABASE_URL ?? '');
    await runMigrations(pool);
    eventLog = new PostgresEventLog(pool);
    approvals = new PostgresApprovalStore(pool);
    knowledge = new MemoryGovernor({ store: new PostgresKnowledgeStore(pool) });

    approveInbox = async (run, gateKey) => {
      const pending = (await approvals.listByRun(run)).filter(
        (record) => record.gateKey === gateKey && record.decidedAt === null,
      );
      for (const record of pending) {
        await approvals.decide(record.id, {
          outcome: 'approved',
          actor: 'human:integration-approver',
          role: 'owner',
          rationale: 'integration test approval',
        });
        expect((await approvals.get(record.id))?.outcome).toBe('approved');
      }
    };
  });

  afterAll(async () => {
    await pool.end();
  });

  it('drives scope → … → specify through the real approvals, knowledge store and event log', async () => {
    // The real durable handoff, with a scripted operator who approves each pending row it raises. The
    // point under test is the Postgres path, so the call-friction of a real wait is honest here.
    const handoff = new DurableApprovalHandoff({
      records: approvals,
      announce: eventLog,
      timeoutMs: 20_000,
      pollMs: 50,
    });
    // Decide each pending approval as soon as it appears, in the background, so `raise` returns.
    const decider = setInterval(() => {
      void approveInbox(runId, RESEARCH_PLAN_GATE).catch(() => undefined);
      void approveInbox(runId, RESEARCH_SCOPE_GATE).catch(() => undefined);
    }, 100);

    try {
      const started = Date.now();
      // The production artifact store writes to the run's own workspace on disk; a fresh instance
      // re-reads it, so the handoff is proven durable rather than held in memory.
      const artifactsRoot = mkdtempSync(join(tmpdir(), 'research-handoff-'));
      const handlers = createResearchHandlers(config, {
        fetcher: fetcher(),
        model: model(),
        policy: new PolicyEngine({ allowedActions: ['web_fetch'] }),
        now: () => Date.parse('2026-11-23T00:00:00.000Z'),
        knowledge,
        approvals: handoff,
        scopes: new EventLogScopes(eventLog, approvals),
        artifacts: new ResearchArtifactStore(artifactsRoot),
      });

      // scope: raises `research.plan` and, with the scripted approver, proceeds.
      const scope = await handlers.scope.run(context('scope'));
      expect(scope.detail).toContain('Scope approved by an operator before collection');

      // discover/collect/normalize/score: score admits findings and writes them to knowledge.
      for (const stage of ['discover', 'collect', 'normalize', 'score'] as const) {
        await handlers[stage].run(context(stage));
      }

      // concept: a real, selected concept from the ranked problems.
      const concept = await handlers[RESEARCH_CONCEPT_STAGE].run(context(RESEARCH_CONCEPT_STAGE));
      expect(concept.detail).toContain('Selected concept:');

      // specify: drafts the brief, raises `research.scope`, and (approved) records the adoption.
      const specify = await handlers[RESEARCH_SPEC_STAGE].run(context(RESEARCH_SPEC_STAGE));
      expect(specify.detail).toContain('Scope approved by an operator and adopted');
      const elapsed = Date.now() - started;
      expect(elapsed).toBeLessThan(30_000);

      // --- persistent result 1: findings are knowledge items in Postgres, project-scoped ---
      const allScoped = await new PostgresKnowledgeStore(pool).scopedItems(projectId);
      // `scopedItems` intentionally includes the shared global/external layers; the run's own findings
      // are the project-scoped ones whose provenance names this run.
      const scored = allScoped.filter((item) => item.provenance.source === `research-run:${runId}`);
      expect(scored.length).toBeGreaterThan(0);
      expect(scored.every((item) => item.projectId === projectId)).toBe(true);
      // The corroborated finding was promoted to project knowledge by the score stage.
      expect(scored.some((item) => item.status === 'project_knowledge' || item.tags.includes('admission:corroborated'))).toBe(true);
      // Retrieval through the governor's project-scoped read sees the run's own items. The window must
      // cover the corpus: the shared global layer accumulates across runs (the database is not reset),
      // and the default 12-item window would otherwise be filled by earlier runs' shared items before
      // this run's project items are reached — a fixture effect, not a product one.
      const items = (
        await knowledge.retrieve({
          task: 'invoice a client',
          projectId,
          maxItems: allScoped.length + 1,
        })
      ).items;
      expect(items.some((entry) => entry.item.provenance.source === `research-run:${runId}`)).toBe(true);

      // --- persistent result 2: the adopted scope is on the event log and resolves only with the approval ---
      const scopes = new EventLogScopes(eventLog, approvals);
      const adopted = await scopes.resolve(runId);
      expect(adopted.title).toBe('Quick invoices');
      expect(adopted.brief).toContain('## Concept');
      expect(adopted.brief).toContain('## Architecture (deterministic scaffold');

      // --- persistent result 3: the research→concept→spec→architecture handoff, re-read from disk ---
      const handoffArtifact = await new ResearchArtifactStore(artifactsRoot).latest(
        runId,
        'product-handoff',
      );
      expect(handoffArtifact).not.toBeNull();
      expect(handoffArtifact?.researchRunId).toBe(runId);
      // It is bound to the very brief the operator approved, by digest, and its operation names it.
      expect(handoffArtifact?.briefDigest).toBe(briefDigest(adopted.brief));
      expect(handoffArtifact?.operation).toContain(
        `sha256:${briefDigest(adopted.brief).slice(0, 16)}`,
      );
      // The selected concept is one of the ranked opportunities the run scored.
      expect(handoffArtifact?.opportunityIds.length).toBeGreaterThan(0);
      if (handoffArtifact?.concept !== null && handoffArtifact?.concept !== undefined) {
        expect(handoffArtifact.opportunityIds).toContain(handoffArtifact.concept.opportunityId);
      }
      // The specification's requirement ids and the architecture over them are the same chain.
      const handoffRequirementIds =
        handoffArtifact?.requirements.map((requirement) => requirement.id) ?? [];
      expect(handoffRequirementIds.length).toBeGreaterThan(0);
      expect(handoffArtifact?.architecture.requirementIds).toEqual(handoffRequirementIds);
      expect(handoffArtifact?.architecture.componentIds.length).toBeGreaterThan(0);
      // Every requirement in the chain cites at least one verified source URL.
      expect(
        handoffArtifact?.requirements.every((requirement) => requirement.evidenceUrls.length > 0),
      ).toBe(true);
      rmSync(artifactsRoot, { recursive: true, force: true });

      // The approval that authorised it is durable and names the exact operation.
      const scopeApprovals = (await approvals.listByRun(runId)).filter(
        (record: ApprovalRecord) => record.gateKey === RESEARCH_SCOPE_GATE,
      );
      expect(scopeApprovals.some((record) => record.outcome === 'approved')).toBe(true);

      // The event log carries the adoption, and its chain still verifies.
      const timeline = await eventLog.readByRun(runId);
      expect(timeline.some((event) => event.type === 'research.scope_adopted')).toBe(true);
      expect(await eventLog.verify()).toMatchObject({ valid: true });
    } finally {
      clearInterval(decider);
      handoff.close();
    }
  }, 120_000);
});
