import { z } from 'zod';

/**
 * The control plane's wire contract (`apps/api` ↔ `apps/control-ui`). One definition, parsed on both
 * sides: the server refuses a body that does not match, and the client refuses a response that does
 * not, so a drift between them is an error rather than a silently wrong screen.
 */

/** Every persisted run state, kept distinct: `unresolved` is not `failed`, and nothing is "done". */
export const RUN_STATUSES = ['pending', 'running', 'succeeded', 'failed', 'unresolved'] as const;
export const RunStatusSchema = z.enum(RUN_STATUSES);
export type RunStatus = z.infer<typeof RunStatusSchema>;

export const RUN_KINDS = [
  'research',
  'concept',
  'spec',
  'arch',
  'build',
  'verify',
  'release',
  'operate',
  'improve',
  'portfolio',
  'product',
] as const;
export const RunKindSchema = z.enum(RUN_KINDS);

const Id = z
  .string()
  .min(1)
  .max(200)
  .regex(/^[A-Za-z0-9._:-]+$/, 'letters, digits and . _ : - only');

/**
 * A run id becomes the BullMQ job id, which refuses an all-digit id and a ':' (outside its own
 * three-part form). An id the queue would refuse must be refused here, before the intent row is
 * written — otherwise the row is orphaned `pending` and the id can never be run.
 */
const RunId = z
  .string()
  .min(1)
  .max(200)
  .regex(/^[A-Za-z0-9._-]+$/, 'letters, digits and . _ - only')
  .refine((value) => !/^\d+$/.test(value), 'a run id must not be all digits');

export const StageSpecSchema = z.strictObject({
  key: z.string().min(1).max(200),
  action: z.string().min(1).max(200),
  resource: z.string().min(1).max(500),
  params: z.record(z.string(), z.unknown()).optional(),
  capability: z.string().min(1).optional(),
  skillId: z.string().min(1).optional(),
  retrySafe: z.boolean().optional(),
  trustLabel: z.enum(['trusted', 'untrusted']).optional(),
  provenanceId: z.string().min(1).optional(),
});

/**
 * A run as the operator submits it. The actor is never part of the body: it is the authenticated
 * principal, so a caller cannot attribute a run to someone else. `runId` is generated when absent.
 */
export const CreateRunBodySchema = z.strictObject({
  runId: RunId.optional(),
  kind: RunKindSchema,
  productId: Id.optional(),
  stages: z.array(StageSpecSchema).min(1).max(100),
});
export type CreateRunBody = z.infer<typeof CreateRunBodySchema>;

/** A task description for the agent path: what the coder builds and the reviewer judges against. */
export const AgentTaskSchema = z.string().trim().min(10).max(20_000);

/**
 * The four agent-path stages for one task, as a worker with the agent path configured executes them.
 * Each stage carries the task as `params.spec` (every stage reads it, because a stage may be the first
 * to run on a redelivered job). Keys, actions, resources and `retrySafe` mirror the runtime's
 * `AGENT_PATH_STAGE_SPECS`: `code` may already have written files, so it is the one stage that is not
 * retry-safe.
 */
export function agentPathStages(task: string): z.infer<typeof StageSpecSchema>[] {
  return agentPathStagesWith({ spec: AgentTaskSchema.parse(task) });
}

function agentPathStagesWith(params: Record<string, unknown>): z.infer<typeof StageSpecSchema>[] {
  return [
    { key: 'plan', action: 'read', resource: 'model:planner', retrySafe: true, params },
    { key: 'code', action: 'write', resource: 'workspace', retrySafe: false, params },
    { key: 'test', action: 'sandbox_exec', resource: 'sandbox:tests', retrySafe: true, params },
    { key: 'review', action: 'read', resource: 'model:reviewer', retrySafe: true, params },
  ];
}

/** The kinds of source the research path covers; the coverage gate asks for all of them. */
export const SOURCE_CATEGORIES = [
  'market',
  'industry',
  'competitor',
  'regulation',
  'community',
  'review',
  'trend',
  'job',
] as const;

/** The most sources one research run may fetch — the same cap the worker enforces. */
export const RESEARCH_MAX_SOURCES = 25;

/** How a run gets its sources: find them itself, use the operator's list, or both. */
export const RESEARCH_SOURCE_MODES = ['auto', 'supplied', 'mixed'] as const;
export const ResearchSourceModeSchema = z.enum(RESEARCH_SOURCE_MODES);
export type ResearchSourceMode = z.infer<typeof ResearchSourceModeSchema>;

/** Which search provider a run uses; `auto` prefers a configured keyed provider, else DuckDuckGo. */
export const RESEARCH_SEARCH_PROVIDERS = ['auto', 'duckduckgo', 'brave', 'tavily'] as const;
export const ResearchSearchProviderSchema = z.enum(RESEARCH_SEARCH_PROVIDERS);
export type ResearchSearchProvider = z.infer<typeof ResearchSearchProviderSchema>;

const DomainSchema = z
  .string()
  .trim()
  .min(3)
  .max(200)
  .regex(
    /^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)+$/i,
    'a domain such as example.com',
  );

/**
 * How a research run finds its sources. Omitted, the run uses the list it was given (`supplied` when
 * there is one, `auto` otherwise). DuckDuckGo needs no key; Brave and Tavily are optional.
 */
export const ResearchDiscoverySchema = z.strictObject({
  mode: ResearchSourceModeSchema.optional(),
  provider: ResearchSearchProviderSchema.optional(),
  maxSources: z.number().int().min(1).max(RESEARCH_MAX_SOURCES).optional(),
  /** e.g. `30d`, `90d`, `1y`; mapped per provider. */
  timeframe: z.string().trim().min(1).max(40).optional(),
  includeDomains: z.array(DomainSchema).max(20).optional(),
  excludeDomains: z.array(DomainSchema).max(20).optional(),
});
export type ResearchDiscovery = z.infer<typeof ResearchDiscoverySchema>;

/** The mode a request resolves to: stated, or `supplied` when it carries sources, else `auto`. */
export function resolvedResearchMode(body: {
  sources?: readonly unknown[] | undefined;
  discovery?: { mode?: ResearchSourceMode | undefined } | undefined;
}): ResearchSourceMode {
  return (
    body.discovery?.mode ?? ((body.sources?.length ?? 0) > 0 ? 'supplied' : 'auto')
  );
}

/**
 * A research request: what to find out, about which market, from which pages. `sources` may be absent
 * when the agent is allowed to find them (`discovery.mode` `auto` or `mixed`), and `supplied` mode
 * still requires at least one — cross-checked below so a request cannot ask for neither.
 */
export const ResearchRequestSchema = z
  .strictObject({
    goal: z.string().trim().min(5).max(500),
    market: z.string().trim().min(2).max(200),
    geography: z.array(z.string().trim().min(1).max(100)).max(20).optional(),
    /** Recency window the provider maps; absent means the provider's default. */
    timeframe: z.string().trim().min(1).max(40).optional(),
    sources: z
      .array(
        z.strictObject({
          url: z
            .string()
            .trim()
            .max(2_000)
            .regex(/^https:\/\/\S+$/, 'an https url'),
          category: z.enum(SOURCE_CATEGORIES),
        }),
      )
      .max(RESEARCH_MAX_SOURCES)
      .optional()
      .default([]),
    discovery: ResearchDiscoverySchema.optional(),
  })
  .refine((body) => resolvedResearchMode(body) !== 'supplied' || body.sources.length > 0, {
    message: 'mode "supplied" needs at least one source',
    path: ['sources'],
  });
export type ResearchRequest = z.infer<typeof ResearchRequestSchema>;
/** What a caller sends: `sources` may be omitted, and the parse fills it in. */
export type ResearchRequestInput = z.input<typeof ResearchRequestSchema>;

/**
 * The research stages (scope → discover → collect → normalize → score) for one request, as a worker
 * with `RESEARCH_PATH=1` executes them. Every stage carries the whole request, so any stage can rebuild
 * what it needs on a redelivered job.
 *
 * `discover` plans the queries and finds the sources when the run may search, and is authorised as
 * `web_search`; a supplied-only run never searches, so its `discover` is a `read` that records the list
 * the operator gave. `collect` is authorised as `web_fetch`, the deny-by-default action an operator
 * grants to let the system read the web.
 *
 * With `draftSpec`, a further stage, `specify`, drafts a build brief from the top ranked problem — every
 * requirement citing the quotes it rests on — and waits for an operator to approve it as a scope. It is
 * retry-safe: a redelivered job resumes the pending approval rather than raising a second one.
 */
export function researchStages(
  request: ResearchRequestInput,
  options: { draftSpec?: boolean } = {},
): z.infer<typeof StageSpecSchema>[] {
  const params = ResearchRequestSchema.parse(request);
  const discovers = resolvedResearchMode(params) !== 'supplied';
  return [
    { key: 'scope', action: 'read', resource: 'research:scope', retrySafe: true, params },
    {
      key: 'discover',
      action: discovers ? 'web_search' : 'read',
      resource: 'research:discovery',
      retrySafe: true,
      params,
    },
    { key: 'collect', action: 'web_fetch', resource: 'research:sources', retrySafe: true, params },
    { key: 'normalize', action: 'read', resource: 'model:extractor', retrySafe: true, params },
    { key: 'score', action: 'read', resource: 'research:score', retrySafe: true, params },
    ...(options.draftSpec === true
      ? [
          {
            key: 'concept',
            action: 'generate',
            resource: 'concepts',
            retrySafe: true,
            params,
          },
          {
            key: 'specify',
            action: 'generate',
            resource: 'research:specification',
            retrySafe: true,
            params,
          },
        ]
      : []),
  ];
}

/** The event the worker appends when an operator-approved research scope is adopted for building. */
export const SCOPE_ADOPTED_EVENT = 'research.scope_adopted';

/**
 * The agent-path stages for a build whose specification is an **approved research scope** rather than
 * a typed task: each stage carries `adoptedScope: true`, and `scopeRun` names the research run whose
 * brief to build (absent: this run's own). The worker reads the brief back and refuses unless an
 * operator approved that exact text, so nothing here can smuggle in a different specification.
 */
export function adoptedScopeStages(scopeRun?: string): z.infer<typeof StageSpecSchema>[] {
  return agentPathStagesWith({
    adoptedScope: true,
    ...(scopeRun === undefined ? {} : { scopeRun: RunId.parse(scopeRun) }),
  });
}

/**
 * A `product` run: research, a drafted scope an operator must approve, then the agent path building
 * exactly that scope — idea to tested code in one run. The build stages run only after `specify`
 * succeeds, and `specify` succeeds only on an approval, so a declined or timed-out scope ends the run
 * before anything is written.
 */
export function productStages(
  request: ResearchRequestInput,
  options: { research?: boolean; spec?: string; scopeRun?: string } = {},
): z.infer<typeof StageSpecSchema>[] {
  // The no-research arm is decided **here**, when the run is built: its research stages are never
  // scheduled. Refusing inside a scheduled `scope` would end the run and stop the planning/build/
  // verification stages that must still run, and `specify` (which calls rank/selectConcept) would
  // re-enter research anyway. Omitting the stages is the only way to guarantee zero research calls.
  if (options.research === false) {
    return researchDisabledStages({ ...(options.spec === undefined ? {} : { spec: options.spec }), ...(options.scopeRun === undefined ? {} : { scopeRun: options.scopeRun }) });
  }
  return [...researchStages(request, { draftSpec: true }), ...adoptedScopeStages()];
}

/**
 * The no-research arm's builder: a run that goes straight to the agent path (plan → code → test →
 * review), with no research stage scheduled at all.
 *
 * The agent path needs a specification, and it resolves an `adoptedScope` from a research run. A
 * no-research run has no such run, so `adoptedScopeStages()` with no `scopeRun` would make planning fail
 * with "the brief it was told to build is missing". The arm therefore requires **exactly one** source:
 * a provided typed brief (`spec`, carried as `params.spec` by every stage) or a separately approved
 * existing scope (`scopeRun`). Supplying neither is refused here, at build time, rather than at plan time
 * in a run that could not have worked. Existing knowledge retrieval remains available; nothing new is
 * collected.
 */
export function researchDisabledStages(
  options: { spec?: string; scopeRun?: string } = {},
): z.infer<typeof StageSpecSchema>[] {
  const spec = typeof options.spec === 'string' && options.spec.trim() !== '' ? options.spec : null;
  const scopeRun =
    typeof options.scopeRun === 'string' && options.scopeRun.trim() !== '' ? options.scopeRun : null;
  if ((spec === null) === (scopeRun === null)) {
    throw new Error(
      'the no-research arm needs exactly one specification source: a typed brief (`spec`) or a ' +
        'separately approved existing scope (`scopeRun`)',
    );
  }
  return spec !== null ? agentPathStages(spec) : adoptedScopeStages(scopeRun ?? undefined);
}

/**
 * The full capstone loop as one run: research → an approved scope → the agent path builds it (plan,
 * code, test, review — verify) → the workspace becomes an immutable image → the image is deployed →
 * the release is operated (health probed, and an unhealthy one raises the alert the remediation loop
 * reads). Every irreversible step is still gated by the existing policy and approval paths: this
 * function only names the stages, it does not grant anything.
 *
 * The deploy and operate stages are included only when their names are supplied, because a worker that
 * does not register them would fail the run — naming a stage is not configuring it.
 */
export function capstoneStages(
  request: ResearchRequestInput,
  options: {
    imageBuild?: string;
    deploy?: string;
    operate?: string;
    portfolio?: string;
    /** False is the no-research arm: the research stages are not scheduled at all. */
    research?: boolean;
    /** The no-research arm's typed brief (exactly one of `spec` / `scopeRun` is required). */
    spec?: string;
    /** A separately approved existing scope for the no-research arm. */
    scopeRun?: string;
  } = {},
): z.infer<typeof StageSpecSchema>[] {
  const build =
    options.research === false
      ? researchDisabledStages({
          ...(options.spec === undefined ? {} : { spec: options.spec }),
          ...(options.scopeRun === undefined ? {} : { scopeRun: options.scopeRun }),
        })
      : adoptedScopeStages();
  return [
    ...(options.research === false ? [] : researchStages(request, { draftSpec: true })),
    ...build,
    ...(options.imageBuild === undefined
      ? []
      : [{ key: options.imageBuild, action: 'write' as const, resource: 'image', retrySafe: false, params: {} }]),
    ...(options.deploy === undefined
      ? []
      : [{ key: options.deploy, action: 'deploy' as const, resource: 'release', retrySafe: false, params: {} }]),
    ...(options.operate === undefined
      ? []
      : [{ key: options.operate, action: 'read' as const, resource: 'deployment:health', retrySafe: true, params: {} }]),
    ...(options.portfolio === undefined
      ? []
      : [{ key: options.portfolio, action: 'read' as const, resource: 'portfolio:decision', retrySafe: true, params: {} }]),
  ];
}

export const RunSchema = z.object({
  runId: z.string(),
  kind: z.string(),
  actor: z.string(),
  productId: z.string().nullable(),
  status: RunStatusSchema,
  attempt: z.number().int().nullable(),
  reason: z.string().nullable(),
  requestedAt: z.string(),
  startedAt: z.string().nullable(),
  finishedAt: z.string().nullable(),
});
export type Run = z.infer<typeof RunSchema>;

export const EventSchema = z.object({
  seq: z.number().int(),
  actor: z.string(),
  type: z.string(),
  payload: z.unknown(),
  at: z.string(),
});
export type Event = z.infer<typeof EventSchema>;

export const ApprovalSchema = z.object({
  id: z.string(),
  runId: z.string(),
  stageId: z.string(),
  gateKey: z.string(),
  /** The exact operations being approved — never a summary (Lies-in-the-Loop defense). */
  operations: z.array(z.string()),
  requiredRoles: z.array(z.string()),
  raisedAt: z.number(),
  decidedAt: z.number().nullable(),
  outcome: z.enum(['approved', 'denied', 'edited', 'escalated']).nullable(),
  actor: z.string().nullable(),
  role: z.string().nullable(),
  rationale: z.string().nullable(),
  latencyMs: z.number().nullable(),
});
export type Approval = z.infer<typeof ApprovalSchema>;

/** A denial must say why; an approval may. */
export const DecisionBodySchema = z.discriminatedUnion('outcome', [
  z.strictObject({ outcome: z.literal('approved'), rationale: z.string().max(4000).default('') }),
  z.strictObject({ outcome: z.literal('denied'), rationale: z.string().trim().min(1).max(4000) }),
]);
export type DecisionBody = z.infer<typeof DecisionBodySchema>;

export const KillSwitchScopeSchema = z.enum(['global', 'product', 'agent']);
export const KillSwitchSchema = z.object({
  id: z.string(),
  scope: KillSwitchScopeSchema,
  scopeRef: z.string().nullable(),
  enabled: z.boolean(),
  reason: z.string(),
  at: z.string(),
});
export type KillSwitch = z.infer<typeof KillSwitchSchema>;

/** `global` has no reference; `product` and `agent` must name one. */
export const SetKillSwitchBodySchema = z
  .strictObject({
    scope: KillSwitchScopeSchema,
    scopeRef: z.string().min(1).max(200).nullable().default(null),
    enabled: z.boolean(),
    reason: z.string().trim().min(1).max(2000),
  })
  .refine((body) => (body.scope === 'global') === (body.scopeRef === null), {
    message: 'scopeRef is required for product/agent switches and must be null for global',
    path: ['scopeRef'],
  });
export type SetKillSwitchBody = z.infer<typeof SetKillSwitchBodySchema>;

export const AlertSchema = z.object({
  seq: z.number().int(),
  at: z.string(),
  alert: z.unknown(),
  ackedBy: z.string().nullable(),
  ackedAt: z.string().nullable(),
});
export type Alert = z.infer<typeof AlertSchema>;

export const ErrorSchema = z.object({ error: z.string(), issues: z.array(z.unknown()).optional() });
export type ApiError = z.infer<typeof ErrorSchema>;

export const RunListSchema = z.object({ runs: z.array(RunSchema) });
export const EventListSchema = z.object({ events: z.array(EventSchema) });
export const ApprovalListSchema = z.object({ approvals: z.array(ApprovalSchema) });
export const KillSwitchListSchema = z.object({ switches: z.array(KillSwitchSchema) });
export const AlertListSchema = z.object({ alerts: z.array(AlertSchema) });
export const CreatedRunSchema = z.object({ runId: z.string() });

/** One gate's decision history (`GET /api/governance/patterns`): analysis only, never a decision. */
export const GatePatternSchema = z.object({
  gateKey: z.string(),
  decided: z.number().int(),
  approved: z.number().int(),
  denied: z.number().int(),
  edited: z.number().int(),
  escalated: z.number().int(),
  medianLatencyMs: z.number().nullable(),
  pattern: z.enum(['always-approved', 'always-denied', 'mixed', 'too-few']),
  note: z.string(),
});
export type GatePattern = z.infer<typeof GatePatternSchema>;
export const GovernancePatternsSchema = z.object({
  decisionsRead: z.number().int(),
  patterns: z.array(GatePatternSchema),
});
export type GovernancePatterns = z.infer<typeof GovernancePatternsSchema>;
