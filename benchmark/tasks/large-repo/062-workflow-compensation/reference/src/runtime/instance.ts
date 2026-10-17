import type { DefinitionRef, StepDefinition, WorkflowDefinition } from '../definition/types.js';
import { clone } from '../json.js';
import type { JsonValue } from '../json.js';

export type InstanceStatus =
  | 'running'
  | 'waiting'
  | 'completed'
  | 'failed'
  | 'cancelled'
  | 'compensating'
  | 'compensated'
  | 'compensation_failed';

export const INSTANCE_STATUSES: readonly InstanceStatus[] = [
  'running',
  'waiting',
  'completed',
  'failed',
  'cancelled',
  'compensating',
  'compensated',
  'compensation_failed',
];

export type StepStatus = 'pending' | 'waiting' | 'completed' | 'failed';

export interface StepState {
  readonly name: string;
  status: StepStatus;
  /** Attempts made so far. */
  attempts: number;
  /** The input of the last attempt; `null` until the step first runs. */
  input: JsonValue | null;
  output: JsonValue | null;
  error: string | null;
  completedAt: number | null;
  /** Attempts of the step's compensation so far. */
  compensationAttempts: number;
}

/** How far undoing an instance's completed steps has got. */
export interface CompensationSummary {
  /** The failure's message, or `'cancelled'`. */
  readonly reason: string;
  /** The step whose failure started it; `null` for a cancel. */
  readonly failedStep: string | null;
  /** The steps compensated so far, in the order they were. */
  compensated: string[];
  /** The completed steps with no compensation, in the order they were passed over. */
  skipped: string[];
  /** The step whose compensation failed; `null` while none has. */
  failed: string | null;
}

export interface WorkflowInstance {
  readonly id: string;
  readonly definition: DefinitionRef;
  status: InstanceStatus;
  readonly input: JsonValue;
  readonly steps: StepState[];
  /** The step being run or waited on; `steps.length` once every step has completed. */
  cursor: number;
  /** When the current step's next attempt is due; `null` when it is due now. */
  wakeAt: number | null;
  /** Every signal received so far, by name. */
  signals: Record<string, JsonValue>;
  /** The names of the completed steps, in the order they completed. */
  completed: string[];
  output: JsonValue | null;
  error: string | null;
  failedStep: string | null;
  /** `null` until the instance starts compensating. */
  compensation: CompensationSummary | null;
  readonly createdAt: number;
  updatedAt: number;
  readonly idempotencyKey: string | null;
  /** Bumped on every save; a save over a newer version is refused. */
  revision: number;
}

export function newInstance(
  id: string,
  definition: WorkflowDefinition,
  input: JsonValue,
  now: number,
  idempotencyKey: string | null,
): WorkflowInstance {
  return {
    id,
    definition: { name: definition.name, version: definition.version },
    status: 'running',
    input: clone(input),
    steps: definition.steps.map((step) => ({
      name: step.name,
      status: 'pending',
      attempts: 0,
      input: null,
      output: null,
      error: null,
      completedAt: null,
      compensationAttempts: 0,
    })),
    cursor: 0,
    wakeAt: null,
    signals: {},
    completed: [],
    output: null,
    error: null,
    failedStep: null,
    compensation: null,
    createdAt: now,
    updatedAt: now,
    idempotencyKey,
    revision: 0,
  };
}

/** Whether an instance will never run again. */
export function isFinished(status: InstanceStatus): boolean {
  return status === 'completed' || status === 'failed' || status === 'cancelled' || status === 'compensated' || status === 'compensation_failed';
}

/** The outputs of the completed steps, by step name. */
export function outputsOf(instance: WorkflowInstance): Record<string, JsonValue> {
  const out: Record<string, JsonValue> = {};
  for (const step of instance.steps) {
    if (step.status === 'completed' && step.output !== null) {
      out[step.name] = step.output;
    }
  }
  return out;
}

export function stepState(instance: WorkflowInstance, name: string): StepState {
  const state = instance.steps.find((step) => step.name === name);
  if (state === undefined) {
    throw new Error(`instance ${instance.id} has no step ${name}`);
  }
  return state;
}

export function currentStep(instance: WorkflowInstance, definition: WorkflowDefinition): StepDefinition | null {
  return definition.steps[instance.cursor] ?? null;
}
