import { createHash } from 'node:crypto';

import {
  ResearchPipeline,
  clusterComplaints,
  draftSpecification,
  extractWithModel,
  renderSpecification,
} from '@buildasaas/research';
import type {
  ExtractionModel,
  Opportunity,
  Problem,
  RawDoc,
  ResearchRecord,
  Source,
  SourceCategory,
  WebFetcher,
  WebFetchResult,
} from '@buildasaas/research';
import type { KnowledgeItem, Observation } from '@buildasaas/memory';
import { AGENT_PATH_STAGE_SPECS, StageOutcome, coveredByStageApproval } from '@buildasaas/runtime';
import type {
  ApprovalHandoff,
  Authorizer,
  RunRequest,
  StageBinding,
  StageContext,
  StageHandler,
  StageSpec,
} from '@buildasaas/runtime';
import type { PendingRunSubmitter } from './pending-dispatch.js';

/**
 * The research path: Phase 1 (`docs/ROADMAP.md`) as four stages a running worker executes —
 * scope → collect → normalize → score — over sources the operator names.
 *
 * - **Every fetch is authorised first**, per host, as the deny-by-default `web_fetch` action, and goes
 *   through a fetcher that honours robots.txt, re-validates every redirect and refuses a name that
 *   resolves to a private address (`HttpSourceFetcher`, `PoliteFetcher`).
 * - **The model may only point at the page.** Extraction keeps a record only when its quote is found
 *   verbatim in the fetched text (`extractWithModel`); what it dropped is counted and reported.
 * - **Every claim names its sources** — the score stage resolves each problem's evidence to the URLs it
 *   was read from, and the Phase 1 gate (every claim sourced) is reported with the result.
 *
 * What it does not do yet, stated rather than implied: it finds no sources itself (no search API — the
 * operator supplies the URLs), the scope is not held for a human approval before collection, and the
 * results live in the run's event log rather than the research tables.
 */
export const RESEARCH_STAGES = ['scope', 'collect', 'normalize', 'score'] as const;

/**
 * The optional fifth stage: a build brief drafted from the top ranked problem, every requirement citing
 * the quotes it rests on, and raised for a human to approve as a scope. Registered beside the four, and
 * run only when a research request asks for it.
 */
export const RESEARCH_SPEC_STAGE = 'specify';

/** The approval gate a drafted scope is raised under. */
export const RESEARCH_SCOPE_GATE = 'research.scope';

/**
 * The action/resource each named research stage is allowed to claim, mirroring the public request
 * template in `packages/contracts` (`researchStages`). Registration binds the handler to it, so a stage
 * labelled `read` cannot reach the handler that fetches the web, calls a model or records findings; the
 * per-effect checks inside the handler remain the seam those effects are authorized at.
 *
 * `collect` is `web_fetch` (not `read`) for exactly that reason: the handler reads external pages.
 */
export const RESEARCH_STAGE_AUTHORIZATIONS: Readonly<
  Record<(typeof RESEARCH_STAGES)[number], StageBinding>
> = {
  scope: { action: 'read', resource: 'research:scope' },
  collect: { action: 'web_fetch', resource: 'research:sources' },
  normalize: { action: 'read', resource: 'model:extractor' },
  score: { action: 'read', resource: 'research:score' },
};

export const SOURCE_CATEGORIES: readonly SourceCategory[] = [
  'market',
  'industry',
  'competitor',
  'regulation',
  'community',
  'review',
  'trend',
  'job',
];

export interface ResearchWorkerConfig {
  /** The most sources one run may fetch. */
  maxSources: number;
}

export const DEFAULT_RESEARCH_MAX_SOURCES = 12;

/** `RESEARCH_PATH=1` registers the four stages; anything else registers nothing. */
export function loadResearchConfig(
  env: NodeJS.ProcessEnv = process.env,
): ResearchWorkerConfig | undefined {
  if ((env.RESEARCH_PATH ?? '').trim() !== '1') {
    return undefined;
  }
  const raw = (env.RESEARCH_MAX_SOURCES ?? '').trim();
  const maxSources = raw === '' ? DEFAULT_RESEARCH_MAX_SOURCES : Number(raw);
  if (!Number.isInteger(maxSources) || maxSources < 1) {
    throw new Error(`RESEARCH_MAX_SOURCES must be an integer >= 1 (got '${raw}')`);
  }
  return { maxSources };
}

export interface ResearchParams {
  goal: string;
  market: string;
  geography: string[];
  timeframe: string;
  sources: { url: string; category: SourceCategory }[];
}

/** The run's request, validated: a malformed one is a confirmed failure that names what is wrong. */
export function parseResearchParams(
  params: Record<string, unknown>,
  maxSources: number,
): ResearchParams {
  const text = (name: string): string => {
    const value = params[name];
    if (typeof value !== 'string' || value.trim() === '') {
      throw new StageOutcome('failed', `research: params.${name} must be a non-empty string`);
    }
    return value.trim();
  };
  const raw = params.sources;
  if (!Array.isArray(raw) || raw.length === 0) {
    throw new StageOutcome(
      'failed',
      'research: params.sources must name at least one {url, category}',
    );
  }
  if (raw.length > maxSources) {
    throw new StageOutcome(
      'failed',
      `research: ${String(raw.length)} sources requested, at most ${String(maxSources)} per run`,
    );
  }
  const sources = raw.map((entry, index) => {
    const source = (entry ?? {}) as { url?: unknown; category?: unknown };
    const category = SOURCE_CATEGORIES.find((known) => known === source.category) ?? 'market';
    if (typeof source.url !== 'string' || !/^https:\/\//i.test(source.url.trim())) {
      throw new StageOutcome('failed', `research: source ${String(index + 1)} needs an https url`);
    }
    return { url: source.url.trim(), category };
  });
  const geography = Array.isArray(params.geography)
    ? params.geography.filter(
        (entry): entry is string => typeof entry === 'string' && entry.trim() !== '',
      )
    : [];
  return {
    goal: text('goal'),
    market: text('market'),
    geography,
    timeframe: typeof params.timeframe === 'string' ? params.timeframe : '',
    sources,
  };
}

export interface ResearchPorts {
  fetcher: WebFetcher;
  model: ExtractionModel;
  policy: Authorizer;
  now?: () => number;
  /**
   * When present, each ranked problem is recorded as knowledge — an **unverified** `discovery` with its
   * quotes and source URLs as evidence — so a later stage (a spec, a build) can cite what research found
   * rather than re-reading the event log. `MemoryGovernor` satisfies it.
   */
  knowledge?: { observe(input: Observation): Promise<KnowledgeItem> };
  /** Where a drafted scope is raised for a human to approve; without it, no scope is ever approved. */
  approvals?: ApprovalHandoff;
  /**
   * Where an approved scope's build is queued: the agent path's four stages, with the approved brief as
   * their `spec`. Present only when the agent path is configured on the worker; without it an approved
   * scope is recorded and no build starts.
   */
  builds?: BuildQueue;
  /** Stages a started build carries after the agent path's four — the release stage, where configured. */
  buildStages?: readonly StageSpec[];
}

/** Records a build request durably for the worker's dispatcher. */
export type BuildQueue = PendingRunSubmitter;

/**
 * The build run an approved scope starts: one per research run, so a redelivered `specify` stage queues
 * the same run again (the queue keys a job by its run id) rather than a second build.
 */
export function buildRunIdFor(researchRunId: string): string {
  return `build-${researchRunId}`;
}

/** How many ranked problems a research run records as knowledge. */
export const RESEARCH_FINDINGS_RECORDED = 10;

interface Session {
  params: ResearchParams;
  sources: Source[];
  docs: RawDoc[] | null;
  failures: { url: string; reason: string }[];
  deduped: string[];
  records: ResearchRecord[] | null;
  extraction: { unsupported: number; malformed: number; truncated: number; failed: string[] };
  ranking: Ranking | null;
}

/** The ranked problems and what backs each, computed once per run and shared by `score` and `specify`. */
interface Ranking {
  opportunities: Opportunity[];
  rubricVersion: string;
  grouping: string;
  gate: { evidenceComplete: boolean; unsourced: number };
  problemOf(opportunity: Opportunity): Problem | undefined;
  /** The opportunity's verified quotes, most confident first, each with the page it was read on. */
  evidenceOf(opportunity: Opportunity, max: number): { quote: string; url: string | null }[];
  urlsOf(opportunity: Opportunity): string[];
}

function sourceId(url: string): string {
  return `src-${createHash('sha256').update(url).digest('hex').slice(0, 12)}`;
}

/** The four handlers, sharing one session per run (each recomputes what it needs if it has none). */
export function createResearchHandlers(
  config: ResearchWorkerConfig,
  ports: ResearchPorts,
): Record<(typeof RESEARCH_STAGES)[number] | typeof RESEARCH_SPEC_STAGE, StageHandler> {
  const sessions = new Map<string, Session>();
  const sessionProjects = new Map<string, string | undefined>();

  const projectFor = (context: StageContext): string | undefined => {
    const runProduct = context.productId?.trim() || undefined;
    const stageProject = typeof context.params.projectId === 'string' ? context.params.projectId.trim() || undefined : undefined;
    if (runProduct !== undefined && stageProject !== undefined && runProduct !== stageProject) {
      throw new StageOutcome('failed', 'research: stage project does not match the run product');
    }
    const requested = runProduct ?? stageProject;
    if (sessions.has(context.runId)) {
      const established = sessionProjects.get(context.runId);
      if (requested !== undefined && requested !== established) {
        throw new StageOutcome('failed', 'research: stage project differs from the established run scope');
      }
      return established;
    }
    return requested;
  };

  /**
   * One internal effect's policy check, for the stage body that is running it. The decision is asked
   * exactly as before; the only thing a stage approval can add is an internal `require_approval` for an
   * action this handler declared and a human approved for this attempt (`coveredByStageApproval`). A
   * `deny` — a kill switch, an unsubstantiated trust label, the allowlist — is returned untouched, and so
   * is a hold for an action the handler did not declare, which fails the stage as it did before.
   */
  const authorize = (
    context: StageContext,
    action: string,
    resource: string,
    productId?: string,
  ): void => {
    let decision: ReturnType<Authorizer['authorize']>;
    try {
      decision = ports.policy.authorize({
        actor: `research:${context.runId}`,
        action,
        resource,
        context: { trustLabel: 'untrusted', ...(productId === undefined ? {} : { productId }) },
      });
    } catch {
      throw new StageOutcome('failed', `research: policy check failed for ${action} on ${resource}`);
    }
    decision = coveredByStageApproval(decision, {
      action,
      stageKey: context.stageKey,
      approvedActions: context.approvedActions,
    });
    if (decision.result !== 'allow') {
      throw new StageOutcome(
        'failed',
        `research: policy ${decision.result} for ${action} on ${resource} — ${decision.reason}`,
      );
    }
  };

  // Each completion is a separately authorized effect: extraction and clustering may make multiple
  // calls, and a policy or kill switch can change between them.
  const authorizedModel = (context: StageContext): ExtractionModel => ({
    complete: (request) => {
      const projectId = projectFor(context);
      const check = (): void => authorize(context, 'model_call', 'model:research', projectId);
      check();
      return ports.model.complete({
        ...request,
        beforeProviderAttempt: check,
        // The stage's abort reaches the provider call, so a cancellation stops an extraction or
        // clustering call in flight. The pipeline never sets this itself: one injection here covers
        // every call it makes through this port.
        ...(context.signal === undefined ? {} : { signal: context.signal }),
        // Names the run and stage on a durable unknown-usage record, so an attempt the provider never
        // reported is attributable after a restart (FA-024). Never sent to the provider.
        runId: context.runId,
        stage: context.stageKey,
      });
    },
  });

  /**
   * Records the top ranked problems as unverified discoveries, each with its quotes and URLs. A finding is
   * a user's claim read on a page, not a verified fact, so it enters memory as evidence and never as
   * knowledge to rely on. A failed write is reported in the stage's detail and never fails the research.
   * Each write is separately authorized, because a kill switch may change while findings are being
   * recorded. A refused or approval-held write stops recording and is reported in the stage detail;
   * the ranking remains useful even when this optional memory operation cannot proceed.
   * `null` when no knowledge port is configured.
   */
  const recordFindings = async (
    context: StageContext,
    session: Session,
    ranked: readonly Opportunity[],
    detailOf: (opportunity: Opportunity) => {
      problem: Problem | undefined;
      quotes: string[];
      urls: string[];
    },
  ): Promise<string | null> => {
    const knowledge = ports.knowledge;
    if (knowledge === undefined) {
      return null;
    }
    const at = new Date((ports.now ?? Date.now)()).toISOString();
    const projectId = projectFor(context);
    let recorded = 0;
    const failed: string[] = [];
    let stopped: string | undefined;
    for (const opportunity of ranked.slice(0, RESEARCH_FINDINGS_RECORDED)) {
      const decision = coveredByStageApproval(
        ports.policy.authorize({
          actor: `research:${context.runId}`,
          action: 'write',
          resource: projectId === undefined ? 'knowledge:unattributed' : `knowledge:project:${projectId}`,
          context: {
            trustLabel: 'untrusted',
            ...(projectId === undefined ? {} : { productId: projectId }),
          },
        }),
        { action: 'write', stageKey: context.stageKey, approvedActions: context.approvedActions },
      );
      if (decision.result !== 'allow') {
        stopped = `Recording stopped: policy ${decision.result} for knowledge write — ${decision.reason}`;
        break;
      }
      const { problem, quotes, urls } = detailOf(opportunity);
      const first = urls[0];
      try {
        await knowledge.observe({
          kind: 'discovery',
          statement:
            `${session.params.market}: users report "${opportunity.title}" ` +
            `(${String(problem?.frequency ?? 0)} mention(s), severity ${(problem?.severity ?? 0).toFixed(2)})`,
          topic: `research:${session.params.market}`,
          scope: 'project',
          ...(projectId === undefined ? {} : { projectId }),
          provenance: {
            source: `research-run:${context.runId}`,
            date: at,
            verificationStatus: 'unverified',
            ...(first === undefined
              ? {}
              : { externalRef: { url: first, authority: new URL(first).hostname } }),
          },
          confidence: 0.5,
          tags: ['research', 'problem', `run:${context.runId}`],
          evidence: [
            ...quotes.map((quote) => ({
              kind: 'quote',
              summary: `“${quote}”`,
              provenance: null,
              trustLabel: 'untrusted' as const,
              observedAt: at,
            })),
            ...urls.map((url) => ({
              kind: 'source',
              summary: url,
              provenance: null,
              trustLabel: 'untrusted' as const,
              observedAt: at,
            })),
          ],
          lastingValueReason:
            'a ranked user problem with cited sources, for the specification that may follow',
          at,
        });
        recorded += 1;
      } catch (error) {
        failed.push(error instanceof Error ? error.message : String(error));
      }
    }
    return (
      `Recorded ${String(recorded)} finding(s) in memory as unverified discoveries, each with its quotes and sources.` +
      (failed.length === 0
        ? ''
        : ` ${String(failed.length)} could not be recorded: ${failed[0] ?? ''}`) +
      (stopped === undefined ? '' : ` ${stopped}`)
    );
  };

  const sessionFor = (context: StageContext): Session => {
    const projectId = projectFor(context);
    const existing = sessions.get(context.runId);
    if (existing !== undefined) {
      return existing;
    }
    const params = parseResearchParams(context.params, config.maxSources);
    const session: Session = {
      params,
      sources: params.sources.map((source) => ({
        id: sourceId(source.url),
        category: source.category,
        url: source.url,
        reliability: 0.5,
      })),
      docs: null,
      failures: [],
      deduped: [],
      records: null,
      extraction: { unsupported: 0, malformed: 0, truncated: 0, failed: [] },
      ranking: null,
    };
    sessions.set(context.runId, session);
    sessionProjects.set(context.runId, projectId);
    return session;
  };

  const collect = async (context: StageContext, session: Session): Promise<RawDoc[]> => {
    if (session.docs !== null) {
      return session.docs;
    }
    const projectId = projectFor(context);
    // The pipeline keeps only *that* a source failed; the reason is the finding, so it is recorded here.
    const reasons = new Map<string, string>();
    const recording: WebFetcher = {
      fetch: async (url, options): Promise<WebFetchResult> => {
        const result = await ports.fetcher.fetch(url, options);
        if (!result.ok) {
          reasons.set(url, result.body.slice(0, 200) || `HTTP ${String(result.status)}`);
        } else if (result.body.trim() === '') {
          reasons.set(url, 'the page had no readable text');
          return { ...result, ok: false };
        }
        return result;
      },
    };
    const pipeline = new ResearchPipeline({
      fetcher: recording,
      retries: 1,
      beforeFetch: (url) => authorize(context, 'web_fetch', `web:${new URL(url).host}`, projectId),
      ...(ports.now === undefined ? {} : { now: ports.now }),
    });
    const { docs, failures, deduped } = await pipeline.collect(session.sources);
    session.docs = docs;
    session.failures = failures.map((source) => ({
      url: source.url,
      reason: reasons.get(source.url) ?? 'unreadable',
    }));
    session.deduped = deduped.map((source) => source.url);
    return docs;
  };

  const normalize = async (context: StageContext, session: Session): Promise<ResearchRecord[]> => {
    if (session.records !== null) {
      return session.records;
    }
    const docs = await collect(context, session);
    const records: ResearchRecord[] = [];
    for (const doc of docs) {
      try {
        const outcome = await extractWithModel(doc, authorizedModel(context));
        records.push(...outcome.records);
        session.extraction.unsupported += outcome.unsupported;
        session.extraction.malformed += outcome.malformed;
        session.extraction.truncated += outcome.truncated ? 1 : 0;
      } catch (error) {
        if (error instanceof StageOutcome) throw error;
        session.extraction.failed.push(
          `${doc.url}: ${error instanceof Error ? error.message : String(error)}`,
        );
      }
    }
    if (docs.length > 0 && session.extraction.failed.length === docs.length) {
      // Nothing was learned from any page: that is a failed stage, not an empty market. Reporting it as
      // "no complaints found" would blame the sources for the extractor's failure.
      throw new StageOutcome(
        'failed',
        `research: extraction failed for every source — ${session.extraction.failed.join('; ')}`,
      );
    }
    session.records = records;
    return records;
  };

  const rank = async (context: StageContext, session: Session): Promise<Ranking> => {
    if (session.ranking !== null) {
      return session.ranking;
    }
    const records = await normalize(context, session);
    const docs = session.docs ?? [];
    const pipeline = new ResearchPipeline({ fetcher: ports.fetcher, clusterThreshold: 0.5 });
    // Problems are grouped by the model, over verified records only; if that call fails, the
    // word-count clustering is the fallback, and the report says which one ranked the list.
    let problems: Problem[];
    let members: Record<string, ResearchRecord[]> = {};
    let grouping: string;
    try {
      const clustered = await clusterComplaints(records, authorizedModel(context));
      problems = clustered.problems;
      members = clustered.members;
      grouping =
        `Grouped by the model over verified complaints` +
        (clustered.rejectedMembers > 0
          ? `; ${String(clustered.rejectedMembers)} grouping reference(s) it returned named no complaint and were ignored`
          : '') +
        '.';
    } catch (error) {
      if (error instanceof StageOutcome) throw error;
      problems = pipeline.mineProblems(records);
      grouping = `Model grouping failed (${error instanceof Error ? error.message : String(error)}); fell back to word-count clustering, which can merge unrelated complaints.`;
    }
    const signals = pipeline.scoreSignals(problems);
    const opportunities = pipeline.buildOpportunities(signals, problems);
    const gate = pipeline.gate(pipeline.packageEvidence(opportunities, docs));
    const urlOf = new Map(docs.map((doc) => [doc.id, doc.url]));
    const byProblem = new Map(problems.map((problem) => [problem.id, problem]));
    const recordsOf = (opportunity: Opportunity): ResearchRecord[] => {
      const problemId = opportunity.problemIds[0] ?? '';
      const own = members[problemId];
      if (own !== undefined) {
        return [...own].sort((a, b) => b.confidence - a.confidence);
      }
      const problem = byProblem.get(problemId);
      return records.filter(
        (record) => record.type === 'complaint' && record.text === problem?.summary,
      );
    };
    const ranking: Ranking = {
      opportunities,
      rubricVersion: signals[0]?.rubricVersion ?? '?',
      grouping,
      gate,
      problemOf: (opportunity) => byProblem.get(opportunity.problemIds[0] ?? ''),
      evidenceOf: (opportunity, max) =>
        recordsOf(opportunity)
          .filter((record) => record.quote !== undefined)
          .slice(0, max)
          .map((record) => ({
            quote: record.quote ?? '',
            url: urlOf.get(record.rawDocId) ?? null,
          })),
      urlsOf: (opportunity) => [
        ...new Set(
          opportunity.evidenceRefs
            .map((ref) => urlOf.get(ref))
            .filter((url) => url !== undefined),
        ),
      ],
    };
    session.ranking = ranking;
    return ranking;
  };

  return {
    scope: {
      requiredAuthorization: RESEARCH_STAGE_AUTHORIZATIONS.scope,
      // Every research stage reads the run's project scope from `projectId`; a stage that supplies a
      // different project than the run's product is refused by the executor before this body runs.
      requiredProjectParam: 'projectId',
      run: async (context) => {
        const session = sessionFor(context);
        const pipeline = new ResearchPipeline({ fetcher: ports.fetcher });
        const plan = pipeline.definePlan({
          goal: session.params.goal,
          market: session.params.market,
          geography: session.params.geography,
          timeframe: session.params.timeframe,
          budgetUsd: 0,
        });
        const { coverage } = pipeline.enumerateSources(session.sources);
        const covered = coverage.filter((entry) => entry.count > 0).map((entry) => entry.category);
        const missing = coverage
          .filter((entry) => entry.count === 0)
          .map((entry) => entry.category);
        return Promise.resolve({
          detail: [
            `Goal: ${plan.goal}`,
            `Market: ${session.params.market}${plan.geography.length > 0 ? ` (${plan.geography.join(', ')})` : ''}`,
            `Question: ${plan.questions.join(' ')}`,
            `${String(session.sources.length)} source(s) covering ${String(covered.length)} of 8 categories (${covered.join(', ')})`,
            ...(missing.length === 0
              ? []
              : [`Not covered: ${missing.join(', ')} — the coverage gate is not met`]),
          ].join('\n'),
        });
      },
    },
    collect: {
      requiredAuthorization: RESEARCH_STAGE_AUTHORIZATIONS.collect,
      // The only internal effect this body performs: one `web_fetch` per host, before each fetch.
      internalActions: ['web_fetch'],
      requiredProjectParam: 'projectId',
      run: async (context) => {
        const session = sessionFor(context);
        const docs = await collect(context, session);
        if (docs.length === 0) {
          throw new StageOutcome(
            'failed',
            `research: no source could be read — ${session.failures.map((failure) => `${failure.url}: ${failure.reason}`).join('; ')}`,
          );
        }
        return {
          detail: [
            `Read ${String(docs.length)} of ${String(session.sources.length)} source(s).`,
            ...docs.map((doc) => `✓ ${doc.url} (${String(doc.content.length)} chars)`),
            ...session.failures.map((failure) => `✗ ${failure.url} — ${failure.reason}`),
            ...session.deduped.map((url) => `= ${url} — same content as another source`),
          ].join('\n'),
        };
      },
    },
    normalize: {
      requiredAuthorization: RESEARCH_STAGE_AUTHORIZATIONS.normalize,
      // The extractor's completions, and the fetches `collect` performs when this stage is the first to
      // need the pages (a redelivery that starts here).
      internalActions: ['model_call', 'web_fetch'],
      requiredProjectParam: 'projectId',
      run: async (context) => {
        const session = sessionFor(context);
        const records = await normalize(context, session);
        const byType = new Map<string, number>();
        for (const record of records) {
          byType.set(record.type, (byType.get(record.type) ?? 0) + 1);
        }
        const { unsupported, malformed, truncated, failed } = session.extraction;
        return {
          detail: [
            `${String(records.length)} evidence record(s), each backed by a verbatim quote: ` +
              ([...byType.entries()]
                .map(([type, count]) => `${type} ${String(count)}`)
                .join(', ') || 'none'),
            `${String(unsupported)} record(s) dropped because their quote was not in the page; ${String(malformed)} malformed.`,
            ...(truncated > 0
              ? [
                  `${String(truncated)} page(s) were longer than the extractor reads; their tail was not read.`,
                ]
              : []),
            ...failed.map((entry) => `✗ extraction failed — ${entry}`),
          ].join('\n'),
        };
      },
    },
    score: {
      requiredAuthorization: RESEARCH_STAGE_AUTHORIZATIONS.score,
      // Ranking reaches the pages, the extractor and the knowledge plane, so all three are declared.
      internalActions: ['model_call', 'web_fetch', 'write'],
      requiredProjectParam: 'projectId',
      run: async (context) => {
        const session = sessionFor(context);
        const ranking = await rank(context, session);
        const { opportunities, gate } = ranking;
        if (opportunities.length === 0) {
          return {
            detail:
              'No recurring problem was found: the sources yielded no complaint records, so there is nothing to rank. ' +
              'Add sources where users describe their pain (reviews, forums, community threads).',
          };
        }
        const findings = await recordFindings(context, session, opportunities, (opportunity) => ({
          problem: ranking.problemOf(opportunity),
          quotes: ranking.evidenceOf(opportunity, 2).map((item) => item.quote),
          urls: ranking.urlsOf(opportunity),
        }));
        const lines = opportunities.slice(0, 10).map((opportunity, index) => {
          const problem = ranking.problemOf(opportunity);
          const urls = ranking.urlsOf(opportunity);
          return [
            `${String(index + 1)}. ${opportunity.title}`,
            `   score ${opportunity.score.toFixed(2)} · ${String(problem?.frequency ?? 0)} mention(s) · severity ${(problem?.severity ?? 0).toFixed(2)}`,
            ...ranking.evidenceOf(opportunity, 2).map((item) => `   “${item.quote}”`),
            `   sources: ${urls.join(', ') || 'none'}`,
          ].join('\n');
        });
        return {
          detail: [
            `Ranked ${String(opportunities.length)} problem(s) by demand signal (rubric ${ranking.rubricVersion}). ${ranking.grouping}`,
            ...lines,
            gate.evidenceComplete
              ? 'Gate: every claim is backed by at least one source that was actually read.'
              : `Gate NOT met: ${String(gate.unsourced)} claim(s) have no source that was read.`,
            ...(findings === null ? [] : [findings]),
          ].join('\n'),
        };
      },
    },
    [RESEARCH_SPEC_STAGE]: {
      // The stage may call models and record a follow-up build; caller-supplied metadata must not
      // authorize it as a read. This matches the public researchStages request template.
      requiredAuthorization: { action: 'generate', resource: 'research:specification' },
      // Ranking again, then the specification's own completions. No write: the scope is raised for a
      // human, and the build it may start is a separate run with its own authority.
      internalActions: ['model_call', 'web_fetch'],
      requiredProjectParam: 'projectId',
      run: async (context) => {
        const session = sessionFor(context);
        const ranking = await rank(context, session);
        const top = ranking.opportunities[0];
        if (top === undefined) {
          throw new StageOutcome(
            'failed',
            'research: nothing to specify — the research ranked no problem',
          );
        }
        let drafted: Awaited<ReturnType<typeof draftSpecification>>;
        try {
          drafted = await draftSpecification(
            {
              goal: session.params.goal,
              market: session.params.market,
              problem: top.title,
              evidence: ranking.evidenceOf(top, 12),
            },
            authorizedModel(context),
          );
        } catch (error) {
          throw new StageOutcome(
            'failed',
            `research: the specification could not be drafted — ${error instanceof Error ? error.message : String(error)}`,
          );
        }
        if (drafted.spec.requirements.length === 0) {
          throw new StageOutcome(
            'failed',
            `research: the drafted specification cited no quote the research verified (${String(drafted.dropped)} requirement(s) dropped), so there is nothing to approve`,
          );
        }
        const spec = renderSpecification(drafted.spec, `research run ${context.runId}`);
        const dropped =
          drafted.dropped === 0
            ? ''
            : `\n${String(drafted.dropped)} drafted requirement(s) cited no verified quote and were dropped.`;
        if (ports.approvals === undefined) {
          throw new StageOutcome(
            'unresolved',
            `No approval inbox is configured, so this scope is NOT approved and no build may start from it.${dropped}\n\n${spec}`,
          );
        }
        const raised = await ports.approvals.raise({
          runId: context.runId,
          stageId: RESEARCH_SPEC_STAGE,
          gateKey: RESEARCH_SCOPE_GATE,
          // The operation names exactly what approving does: adopt this brief as a build's scope.
          operations: [
            `adopt "${drafted.spec.title}" (below) as the specification of a build, from research run ${context.runId}`,
          ],
          evidence: [spec],
        });
        if (raised.record.outcome !== 'approved') {
          throw new StageOutcome(
            'failed',
            `The scope was not approved (${raised.record.outcome}); no build may start from it.${dropped}\n\n${spec}`,
          );
        }
        if (ports.builds === undefined) {
          return {
            detail: `Scope approved by an operator. No build was started: the agent path is not configured on this worker.${dropped}\n\n${spec}`,
          };
        }
        // What the operator approved is exactly this: the brief, with its cited evidence, as a build's
        // specification. The build is the agent path's four stages, authorized as any build is.
        const buildRunId = buildRunIdFor(context.runId);
        const actor = raised.record.actor ?? `research:${context.runId}`;
        const request: RunRequest = {
          runId: buildRunId,
          actor,
          kind: 'build',
          stages: [...AGENT_PATH_STAGE_SPECS, ...(ports.buildStages ?? [])].map((stage) => ({
            ...stage,
            params: { spec, researchRunId: context.runId },
          })),
        };
        const submission = await ports.builds.submit(request);
        return {
          detail: `Scope approved by an operator; build run ${buildRunId} ${submission === 'created' ? 'recorded for dispatch' : 'already recorded'}.${dropped}\n\n${spec}`,
        };
      },
    },
  };
}
