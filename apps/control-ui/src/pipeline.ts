import type { Event } from '@buildasaas/contracts';

/**
 * The five phases the mockups draw (Home's *Build pipeline* and Run Details' *Execution pipeline*),
 * derived from the stage keys the engine actually recorded — never from a made-up schedule.
 *
 * The mapping is the run's own vocabulary: a research run's `scope`/`discover`/`collect`/`normalize`/
 * `score` are Research; the agent path's `plan` is Planning; `code` is Building; `test` is Testing; and
 * the deployment subsystem's own stages are Deployment. A phase with no matching stage in this run is
 * reported as `absent`, not as `pending`: a build that never deploys has no Deployment step, and
 * showing one pending forever would be a lie about what the run was asked to do.
 */
export const PHASES = ['Research', 'Planning', 'Building', 'Testing', 'Deployment'] as const;
export type Phase = (typeof PHASES)[number];

/** Which stage keys belong to which phase. Order inside a phase follows this list. */
const PHASE_STAGES: Record<Phase, readonly string[]> = {
  Research: ['scope', 'discover', 'collect', 'normalize', 'score', 'concept', 'specify', 'phases'],
  Planning: ['plan'],
  Building: ['code', 'image'],
  Testing: ['test', 'verify'],
  Deployment: ['deploy', 'operate', 'release'],
};

/**
 * `absent` — this run has no stage in the phase, so it is not part of the run's work.
 * `pending` — the phase has a stage but nothing has finished or started it yet.
 * `active`  — the phase's stage is the one currently running.
 * `done`    — every stage in the phase succeeded.
 * `failed`  — a stage in the phase failed or was left unresolved.
 */
export type PhaseState = 'absent' | 'pending' | 'active' | 'done' | 'failed';

export interface PhaseProgress {
  phase: Phase;
  state: PhaseState;
  /** The stage keys of this phase the run carries, in the order they are listed above. */
  stages: string[];
  /** The label the stepper prints under the dot: `Complete`, `In progress`, `Pending`, `—`. */
  label: string;
}

const STATE_LABEL: Record<PhaseState, string> = {
  absent: '—',
  pending: 'Pending',
  active: 'In progress',
  done: 'Complete',
  failed: 'Failed',
};

type Fields = Record<string, unknown>;
const fields = (value: unknown): Fields =>
  typeof value === 'object' && value !== null ? (value as Fields) : {};

/** The stage key a stage-scoped event names, from `payload.key` (the executor's own shape). */
function stageKey(event: Event): string | null {
  const key = fields(event.payload).key;
  return typeof key === 'string' && key !== '' ? key : null;
}

/** Which stage keys the run carries — from every event that names one, in any state. */
function stagesPresent(events: readonly Event[]): Set<string> {
  const present = new Set<string>();
  for (const event of events) {
    if (!event.type.startsWith('stage.')) {
      continue;
    }
    const key = stageKey(event);
    if (key !== null) {
      present.add(key);
    }
  }
  return present;
}

/**
 * The per-phase state of one run, from its events. A stage's own outcome decides `done`/`failed`; the
 * newest event for a key wins, so a stage that failed and was retried to success reads as done.
 */
export function phaseProgress(events: readonly Event[], runStatus: string): PhaseProgress[] {
  const present = stagesPresent(events);
  const newest = new Map<string, string>();
  for (const event of events) {
    if (!event.type.startsWith('stage.')) {
      continue;
    }
    const key = stageKey(event);
    if (key !== null) {
      newest.set(key, event.type);
    }
  }
  const running = runStatus === 'running' || runStatus === 'pending';
  // The phase the run is currently in: the last phase that has any recorded event, when running.
  const lastTouched = PHASES.reduce<Phase | null>((found, phase) => {
    const stages = PHASE_STAGES[phase].filter((key) => present.has(key));
    return stages.some((key) => newest.has(key)) ? phase : found;
  }, null);

  return PHASES.map((phase) => {
    const stages = PHASE_STAGES[phase].filter((key) => present.has(key));
    if (stages.length === 0) {
      return { phase, state: 'absent' as PhaseState, stages: [], label: STATE_LABEL.absent };
    }
    const outcomes = stages.map((key) => newest.get(key) ?? null);
    let state: PhaseState;
    if (outcomes.some((outcome) => outcome === 'stage.failed' || outcome === 'stage.unresolved')) {
      state = 'failed';
    } else if (outcomes.every((outcome) => outcome === 'stage.succeeded')) {
      state = 'done';
    } else if (outcomes.some((outcome) => outcome !== null) || (running && phase === lastTouched)) {
      state = 'active';
    } else {
      state = 'pending';
    }
    return { phase, state, stages, label: STATE_LABEL[state] };
  });
}

/**
 * How far a run has got, as a fraction over the phases it actually carries — not over all five. A
 * three-phase build that finished two of them is 2/3 done, not 40%.
 */
export function phaseFraction(progress: readonly PhaseProgress[]): number {
  const carried = progress.filter((entry) => entry.state !== 'absent');
  if (carried.length === 0) {
    return 0;
  }
  const done = carried.filter((entry) => entry.state === 'done').length;
  return done / carried.length;
}

/** One line of the mockup's *Recent activity* / *Live execution log*. */
export interface ActivityLine {
  seq: number;
  at: string;
  type: string;
  text: string;
  tone: 'normal' | 'warn' | 'good';
}

/**
 * A human sentence for an event, or null for one there is nothing useful to say about. This is a
 * description of the record, never an interpretation of it: an unknown type is labelled as itself.
 */
export function describeEvent(event: Event): ActivityLine {
  const payload = fields(event.payload);
  const stage = stageKey(event);
  const base = { seq: event.seq, at: event.at, type: event.type, text: '' };

  switch (event.type) {
    case 'run.started':
      return { ...base, tone: 'normal', text: `Run started by ${event.actor}` };
    case 'run.finished':
      return {
        ...base,
        tone: typeof payload.status === 'string' && payload.status === 'succeeded' ? 'good' : 'normal',
        text: `Run finished: ${typeof payload.status === 'string' ? payload.status : 'state not recorded'}`,
      };
    case 'stage.succeeded': {
      const detail = typeof payload.detail === 'string' ? payload.detail.trim() : '';
      return {
        ...base,
        tone: 'good',
        text: `Stage '${stage ?? 'unknown'}' completed${detail === '' ? '' : ` — ${detail.split('\n')[0] ?? ''}`}`,
      };
    }
    case 'stage.failed':
      return {
        ...base,
        tone: 'warn',
        text: `Stage '${stage ?? 'unknown'}' failed: ${typeof payload.reason === 'string' ? payload.reason : 'no reason was recorded'}`,
      };
    case 'stage.unresolved':
      return {
        ...base,
        tone: 'warn',
        text: `Stage '${stage ?? 'unknown'}' is unresolved: ${typeof payload.reason === 'string' ? payload.reason : 'the outcome is unknown'}`,
      };
    case 'approval.raised':
      return {
        ...base,
        tone: 'warn',
        text: `Approval requested${typeof payload.gateKey === 'string' ? ` for ${payload.gateKey}` : ''}`,
      };
    case 'approval.decided':
      return {
        ...base,
        tone: typeof payload.outcome === 'string' && payload.outcome === 'denied' ? 'warn' : 'good',
        text: `Approval ${typeof payload.outcome === 'string' ? payload.outcome : 'decided'} by ${event.actor}`,
      };
    case 'model.usage': {
      const cost = typeof payload.costUsd === 'number' ? `$${payload.costUsd.toFixed(4)}` : 'cost not reported';
      return {
        ...base,
        tone: 'normal',
        text: `Model call on '${stage ?? 'unknown'}' — ${cost}`,
      };
    }
    case 'orchestration.outcome':
      return {
        ...base,
        tone: 'normal',
        text: `Orchestration decided: ${typeof payload.finalStrategy === 'string' ? payload.finalStrategy : 'strategy not recorded'}`,
      };
    case 'alert.raised':
      return { ...base, tone: 'warn', text: `Alert raised: ${typeof payload.rule === 'string' ? payload.rule : event.type}` };
    case 'kill_switch.set': {
      const scope = typeof payload.scope === 'string' ? payload.scope : 'unknown';
      return {
        ...base,
        tone: 'warn',
        text: `Kill switch ${payload.enabled === true ? 'engaged' : 'released'} (${scope})`,
      };
    }
    default:
      return { ...base, tone: 'normal', text: event.type };
  }
}

/** Event types that always matter to an operator, in the order the activity feed prefers. */
const ATTENTION = new Set([
  'stage.failed',
  'stage.unresolved',
  'approval.raised',
  'alert.raised',
  'kill_switch.set',
]);

/**
 * The newest events across runs, for the Home screen's *Recent activity*: the ones needing attention
 * first, then the rest, so a failure is not buried under a hundred model calls.
 */
export function recentActivity(events: readonly Event[], limit: number): ActivityLine[] {
  const described = [...events].reverse().map(describeEvent);
  const attention = described.filter((line) => ATTENTION.has(line.type));
  const rest = described.filter((line) => !ATTENTION.has(line.type));
  return [...attention, ...rest].slice(0, limit);
}
