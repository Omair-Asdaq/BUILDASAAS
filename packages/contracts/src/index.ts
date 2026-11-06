import { z } from 'zod';

/**
 * The control plane's wire contract (`apps/api` ↔ `apps/control-ui`). One definition, parsed on both
 * sides: the server refuses a body that does not match, and the client refuses a response that does
 * not, so a drift between them is an error rather than a silently wrong screen.
 */

/**
 * Every persisted run state, kept distinct: `unresolved` is not `failed`, and nothing is "done".
 * `canceled` says the run stopped because an operator asked it to; it is a verdict about intent, not a
 * claim that an effect was rolled back (migration `0022_run_cancel`).
 */
export const RUN_STATUSES = [
  'pending',
  'running',
  'succeeded',
  'failed',
  'unresolved',
  'canceled',
] as const;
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
}).superRefine((body, ctx) => {
  const seen = new Set<string>();
  body.stages.forEach((stage, index) => {
    if (stage.key.trim() === '') {
      ctx.addIssue({ code: 'custom', path: ['stages', index, 'key'], message: 'stage key must not be blank' });
    } else if (seen.has(stage.key)) {
      ctx.addIssue({ code: 'custom', path: ['stages', index, 'key'], message: 'stage key must be unique within the run' });
    }
    seen.add(stage.key);
  });
});
export type CreateRunBody = z.infer<typeof CreateRunBodySchema>;

/** A task description for the agent path: what the coder builds and the reviewer judges against. */
export const AgentTaskSchema = z.string().trim().min(10).max(20_000);

/**
 * The four agent-path stages for one task, as a worker with the agent path configured executes them.
 * Each stage carries the task as `params.spec` (every stage reads it, because a stage may be the first
 * to run on a redelivered job). Keys, actions, resources and `retrySafe` mirror the runtime's
 * `AGENT_PATH_STAGE_SPECS`: `code` may already have written files, so it does not request retry-safe
 * handling. The request flag does not itself establish safety; the registered handler must attest too.
 *
 * With `release`, a fifth stage, `package`, follows the review: a worker configured to release builds
 * (`RELEASE_PROJECT_ID`) builds the reviewed workspace into an image and queues a release run that asks the
 * deployment subsystem to deploy it. A worker that does not release has no handler for it, so the run fails
 * there rather than pretending to ship.
 */
export function agentPathStages(
  task: string,
  options: { release?: boolean } = {},
): z.infer<typeof StageSpecSchema>[] {
  const spec = AgentTaskSchema.parse(task);
  return [
    { key: 'plan', action: 'read', resource: 'model:planner', retrySafe: true, params: { spec } },
    { key: 'code', action: 'write', resource: 'workspace', retrySafe: false, params: { spec } },
    {
      key: 'test',
      action: 'sandbox_exec',
      resource: 'sandbox:tests',
      retrySafe: true,
      params: { spec },
    },
    {
      key: 'review',
      action: 'read',
      resource: 'model:reviewer',
      retrySafe: true,
      params: { spec },
    },
    ...(options.release === true
      ? [
          {
            key: 'package',
            action: 'package',
            resource: 'image:workspace',
            retrySafe: true,
            params: { spec },
          },
        ]
      : []),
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

/** A research request: what to find out, about which market, from which pages. */
export const ResearchRequestSchema = z.strictObject({
  goal: z.string().trim().min(5).max(500),
  market: z.string().trim().min(2).max(200),
  geography: z.array(z.string().trim().min(1).max(100)).max(20).optional(),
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
    .min(1)
    .max(25),
});
export type ResearchRequest = z.infer<typeof ResearchRequestSchema>;

/**
 * The four research stages (scope → collect → normalize → score) for one request, as a worker with
 * `RESEARCH_PATH=1` executes them. Every stage carries the whole request, so any stage can rebuild what
 * it needs on a redelivered job. `collect` is authorised as `web_fetch`, the deny-by-default action an
 * operator grants to let the system read the web.
 *
 * With `draftSpec`, a fifth stage, `specify`, drafts a build brief from the top ranked problem — every
 * requirement citing the quotes it rests on — and waits for an operator to approve it as a scope. It is
 * requested as retry-safe; actual retry handling also requires a trusted handler declaration.
 */
export function researchStages(
  request: ResearchRequest,
  options: { draftSpec?: boolean } = {},
): z.infer<typeof StageSpecSchema>[] {
  const params = ResearchRequestSchema.parse(request);
  return [
    { key: 'scope', action: 'read', resource: 'research:scope', retrySafe: true, params },
    { key: 'collect', action: 'web_fetch', resource: 'research:sources', retrySafe: true, params },
    { key: 'normalize', action: 'read', resource: 'model:extractor', retrySafe: true, params },
    { key: 'score', action: 'read', resource: 'research:score', retrySafe: true, params },
    ...(options.draftSpec === true
      ? [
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

/**
 * The operator's attestation for a hand-set verdict. `workStopped` is a literal `true`, so a body
 * that omits it — or says `false` — is refused before any store is asked: the system never concludes
 * by itself that stalled work has stopped, and a verdict nobody attested to is not recorded.
 */
export const RecoveryEvidenceSchema = z.strictObject({
  workStopped: z.literal(true),
  reference: z.string().trim().min(1).max(500),
});
export type RecoveryEvidence = z.infer<typeof RecoveryEvidenceSchema>;

/** A hand-set verdict. `succeeded` is deliberately absent: no operator can attest to success. */
export const RecoveryVerdictSchema = z.enum(['failed', 'unresolved']);

export const ResolveStalledRunBodySchema = z.strictObject({
  status: RecoveryVerdictSchema,
  reason: z.string().trim().min(1).max(2_000),
  evidence: RecoveryEvidenceSchema,
});
export type ResolveStalledRunBody = z.infer<typeof ResolveStalledRunBodySchema>;

export const EscalateStalledClaimBodySchema = z.strictObject({
  stageKey: z.string().min(1).max(200),
  effectKey: z.string().min(1).max(200),
  reason: z.string().trim().min(1).max(2_000),
  evidence: RecoveryEvidenceSchema,
});
export type EscalateStalledClaimBody = z.infer<typeof EscalateStalledClaimBodySchema>;

/**
 * The operator's evidence for resolving one stalled claim. There is no `workStopped` flag here: the
 * question is not whether the work stopped but whether the effect happened, and `outcome` answers it.
 * `reference` is where the conclusion came from; the system cannot verify either field.
 */
export const ClaimResolutionEvidenceSchema = z.strictObject({
  reference: z.string().trim().min(1).max(500),
  detail: z.string().trim().min(1).max(2_000).optional(),
});
export type ClaimResolutionEvidence = z.infer<typeof ClaimResolutionEvidenceSchema>;

/**
 * Resolving a stalled claim. `applied` records the effect as done; `not-applied` **re-arms** it — the
 * stalled claim is deleted so a later attempt can take it — and is therefore an explicit override of
 * the at-most-once contract, not a routine retry. `unknown` is deliberately absent: a resolution that
 * resolves nothing is not a resolution.
 */
export const ClaimResolutionBodySchema = z.strictObject({
  stageKey: z.string().min(1).max(200),
  effectKey: z.string().min(1).max(200),
  outcome: z.enum(['applied', 'not-applied']),
  evidence: ClaimResolutionEvidenceSchema,
});
export type ClaimResolutionBody = z.infer<typeof ClaimResolutionBodySchema>;

/**
 * One recorded resolution. `outcome` is what the operator attested; `result` is what the ledger did
 * with it. They differ when an `applied` confirmation meets a claim that was already applied.
 */
export const ClaimResolutionSchema = z.object({
  runId: z.string(),
  stageKey: z.string(),
  effectKey: z.string(),
  outcome: z.enum(['applied', 'not-applied']),
  result: z.enum(['applied', 'already-applied', 'rearmed']),
  evidence: z.object({ reference: z.string(), detail: z.string().optional() }),
  actor: z.string(),
  at: z.string(),
});
export type ClaimResolution = z.infer<typeof ClaimResolutionSchema>;

/**
 * A cancellation request — the operator's *intent*, not an outcome. The reason is optional; the actor
 * is never part of the body, because it is the authenticated principal.
 */
export const CancelRunBodySchema = z.strictObject({
  reason: z.string().trim().min(1).max(2_000).optional(),
});
export type CancelRunBody = z.infer<typeof CancelRunBodySchema>;

/**
 * What the cancel route answers: the run and when the intent was recorded. It deliberately says
 * nothing about effects — no claim was released, and no stage already running was interrupted.
 */
export const CancelRunResultSchema = z.object({
  runId: z.string(),
  status: z.literal('cancel_requested'),
  cancelRequestedAt: z.string(),
});
export type CancelRunResult = z.infer<typeof CancelRunResultSchema>;

/**
 * The operator's evidence for closing a durable reservation hold: where the conclusion came from. The
 * system cannot verify it — nobody here reads a provider's statement — so the reference is what a later
 * reader has to go on.
 */
export const ReservationEvidenceSchema = z.strictObject({
  reference: z.string().trim().min(1).max(500),
  detail: z.string().trim().min(1).max(2_000).optional(),
});
export type ReservationEvidence = z.infer<typeof ReservationEvidenceSchema>;

/**
 * Settling an open reservation hold with what the attempt actually used. Both numbers are required: a
 * settled hold states what happened. They are the operator's finding, not a provider invoice and not a
 * reconciliation, and `actor` is never in the body because it is the authenticated principal.
 *
 * A non-finite or negative number is refused here. zod's `number` rejects `NaN` and `Infinity` on its
 * own, so `actualUsd` is a finite, non-negative amount without a separate refinement.
 */
export const SettleReservationBodySchema = z.strictObject({
  actualTokens: z.number().int().nonnegative(),
  actualUsd: z.number().nonnegative(),
  evidence: ReservationEvidenceSchema,
});
export type SettleReservationBody = z.infer<typeof SettleReservationBodySchema>;

/**
 * Releasing an open hold whose attempt never reached the provider: the evidence, and **no numbers** —
 * a release states that nothing was spent, so there is nothing to record as spent.
 */
export const ReleaseReservationBodySchema = z.strictObject({
  evidence: ReservationEvidenceSchema,
});
export type ReleaseReservationBody = z.infer<typeof ReleaseReservationBodySchema>;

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

/** A run that never reached a terminal state — the other half of the recovery worklist. */
export const UnfinishedRunSchema = z.object({
  runId: z.string(),
  status: RunStatusSchema,
  requestedAt: z.string(),
  startedAt: z.string().nullable(),
});

/** A claim whose effect was never recorded complete; `ownerToken` is null on a pre-`0019` row. */
export const StalledEffectSchema = z.object({
  runId: z.string(),
  stageKey: z.string(),
  effectKey: z.string(),
  detail: z.string(),
  claimedAt: z.string(),
  ownerToken: z.string().nullable(),
});

export const RecoveryWorklistSchema = z.object({
  runs: z.array(UnfinishedRunSchema),
  effects: z.array(StalledEffectSchema),
});
export type RecoveryWorklist = z.infer<typeof RecoveryWorklistSchema>;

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
