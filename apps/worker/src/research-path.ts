import { createHash } from 'node:crypto';

import { ResearchPipeline, clusterComplaints, extractWithModel } from '@buildasaas/research';
import type {
  ExtractionModel,
  Problem,
  RawDoc,
  ResearchRecord,
  Source,
  SourceCategory,
  WebFetcher,
  WebFetchResult,
} from '@buildasaas/research';
import { StageOutcome } from '@buildasaas/runtime';
import type { Authorizer, StageContext, StageHandler } from '@buildasaas/runtime';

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
}

interface Session {
  params: ResearchParams;
  sources: Source[];
  docs: RawDoc[] | null;
  failures: { url: string; reason: string }[];
  deduped: string[];
  records: ResearchRecord[] | null;
  extraction: { unsupported: number; malformed: number; truncated: number; failed: string[] };
}

function sourceId(url: string): string {
  return `src-${createHash('sha256').update(url).digest('hex').slice(0, 12)}`;
}

/** The four handlers, sharing one session per run (each recomputes what it needs if it has none). */
export function createResearchHandlers(
  config: ResearchWorkerConfig,
  ports: ResearchPorts,
): Record<(typeof RESEARCH_STAGES)[number], StageHandler> {
  const sessions = new Map<string, Session>();

  const authorize = (actor: string, action: string, resource: string): void => {
    const decision = ports.policy.authorize({
      actor,
      action,
      resource,
      context: { trustLabel: 'untrusted' },
    });
    if (decision.result !== 'allow') {
      throw new StageOutcome(
        'failed',
        `research: policy ${decision.result} for ${action} on ${resource} — ${decision.reason}`,
      );
    }
  };

  const sessionFor = (context: StageContext): Session => {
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
    };
    sessions.set(context.runId, session);
    return session;
  };

  const collect = async (context: StageContext, session: Session): Promise<RawDoc[]> => {
    if (session.docs !== null) {
      return session.docs;
    }
    const actor = `research:${context.runId}`;
    for (const source of session.sources) {
      authorize(actor, 'web_fetch', `web:${new URL(source.url).host}`);
    }
    // The pipeline keeps only *that* a source failed; the reason is the finding, so it is recorded here.
    const reasons = new Map<string, string>();
    const recording: WebFetcher = {
      fetch: async (url): Promise<WebFetchResult> => {
        const result = await ports.fetcher.fetch(url);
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
        const outcome = await extractWithModel(doc, ports.model);
        records.push(...outcome.records);
        session.extraction.unsupported += outcome.unsupported;
        session.extraction.malformed += outcome.malformed;
        session.extraction.truncated += outcome.truncated ? 1 : 0;
      } catch (error) {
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

  return {
    scope: {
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
      run: async (context) => {
        const session = sessionFor(context);
        const records = await normalize(context, session);
        const docs = session.docs ?? [];
        const pipeline = new ResearchPipeline({ fetcher: ports.fetcher, clusterThreshold: 0.5 });
        // Problems are grouped by the model, over verified records only; if that call fails, the
        // word-count clustering is the fallback, and the report says which one ranked the list.
        let problems: Problem[];
        let members: Record<string, ResearchRecord[]> = {};
        let grouping: string;
        try {
          const clustered = await clusterComplaints(records, ports.model);
          problems = clustered.problems;
          members = clustered.members;
          grouping =
            `Grouped by the model over verified complaints` +
            (clustered.rejectedMembers > 0
              ? `; ${String(clustered.rejectedMembers)} grouping reference(s) it returned named no complaint and were ignored`
              : '') +
            '.';
        } catch (error) {
          problems = pipeline.mineProblems(records);
          grouping = `Model grouping failed (${error instanceof Error ? error.message : String(error)}); fell back to word-count clustering, which can merge unrelated complaints.`;
        }
        const signals = pipeline.scoreSignals(problems);
        const opportunities = pipeline.buildOpportunities(signals, problems);
        const evidence = pipeline.packageEvidence(opportunities, docs);
        const gate = pipeline.gate(evidence);
        const urlOf = new Map(docs.map((doc) => [doc.id, doc.url]));
        const byProblem = new Map(problems.map((problem) => [problem.id, problem]));
        const quotesFor = (problemId: string): string[] => {
          const own = members[problemId];
          if (own !== undefined) {
            return [...own]
              .sort((a, b) => b.confidence - a.confidence)
              .map((record) => record.quote)
              .filter((quote): quote is string => quote !== undefined)
              .slice(0, 2);
          }
          const problem = byProblem.get(problemId);
          const found = records.find(
            (record) => record.type === 'complaint' && record.text === problem?.summary,
          )?.quote;
          return found === undefined ? [] : [found];
        };
        if (opportunities.length === 0) {
          return {
            detail:
              'No recurring problem was found: the sources yielded no complaint records, so there is nothing to rank. ' +
              'Add sources where users describe their pain (reviews, forums, community threads).',
          };
        }
        const lines = opportunities.slice(0, 10).map((opportunity, index) => {
          const problemId = opportunity.problemIds[0] ?? '';
          const problem = byProblem.get(problemId);
          const urls = [
            ...new Set(
              opportunity.evidenceRefs
                .map((ref) => urlOf.get(ref))
                .filter((url) => url !== undefined),
            ),
          ];
          return [
            `${String(index + 1)}. ${opportunity.title}`,
            `   score ${opportunity.score.toFixed(2)} · ${String(problem?.frequency ?? 0)} mention(s) · severity ${(problem?.severity ?? 0).toFixed(2)}`,
            ...quotesFor(problemId).map((quote) => `   “${quote}”`),
            `   sources: ${urls.join(', ') || 'none'}`,
          ].join('\n');
        });
        return {
          detail: [
            `Ranked ${String(opportunities.length)} problem(s) by demand signal (rubric ${signals[0]?.rubricVersion ?? '?'}). ${grouping}`,
            ...lines,
            gate.evidenceComplete
              ? 'Gate: every claim is backed by at least one source that was actually read.'
              : `Gate NOT met: ${String(gate.unsourced)} claim(s) have no source that was read.`,
          ].join('\n'),
        };
      },
    },
  };
}
