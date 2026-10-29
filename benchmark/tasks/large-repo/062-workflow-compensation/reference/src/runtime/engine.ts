import type { Clock } from '../clock.js';
import { retryOf } from '../definition/types.js';
import type { TaskStep, WaitStep, WorkflowDefinition } from '../definition/types.js';
import { WorkflowError, messageOf } from '../errors.js';
import { IdGenerator } from '../ids.js';
import { resolveInput } from '../io/input-mapping.js';
import { clone, isJson } from '../json.js';
import type { JsonValue } from '../json.js';
import { Metrics } from '../observability/metrics.js';
import type { DefinitionRegistry } from '../registry/definitions.js';
import type { HandlerRegistry } from '../registry/handlers.js';
import type { WorkflowStore } from '../store/store.js';
import { CANCELLED, beginSummary, compensableStep, compensationPolicy, hasCompensations, nextToHandle } from './compensation.js';
import type { CompensableStep } from './compensation.js';
import type { HistoryEvent, HistoryEventType } from './history.js';
import { newInstance, outputsOf, stepState } from './instance.js';
import type { WorkflowInstance } from './instance.js';
import { moveTo } from './lifecycle.js';
import { runAttempt } from './step-runner.js';

export interface EngineOptions {
  store: WorkflowStore;
  definitions: DefinitionRegistry;
  handlers: HandlerRegistry;
  clock: Clock;
  metrics?: Metrics;
}

export interface StartOptions {
  /** The instance's id; one is generated when not given. */
  id?: string;
  /** Starting twice with the same key returns the first instance instead of starting another. */
  idempotencyKey?: string;
  version?: number;
}

/** The most units of work one `runUntilIdle` call does: a guard against a workflow that never settles. */
export const MAX_UNITS_PER_RUN = 10_000;

/**
 * Runs instances one unit of work at a time: one attempt of a task step, reaching a wait step, or one attempt
 * of a compensation. Every unit ends with the instance saved, so an engine built over the same store carries
 * on from there.
 */
export class Engine {
  readonly metrics: Metrics;
  private readonly ids = new IdGenerator();

  constructor(private readonly options: EngineOptions) {
    this.metrics = options.metrics ?? new Metrics();
    this.ids.seed('wf', options.store.list().map((instance) => instance.id));
  }

  private get store(): WorkflowStore {
    return this.options.store;
  }

  private record(instance: WorkflowInstance, type: HistoryEventType, detail: Record<string, JsonValue> = {}): HistoryEvent {
    return this.store.append({ instanceId: instance.id, type, at: this.options.clock.now(), detail });
  }

  private save(instance: WorkflowInstance): void {
    instance.updatedAt = this.options.clock.now();
    this.store.save(instance);
  }

  private definitionOf(instance: WorkflowInstance): WorkflowDefinition {
    return this.options.definitions.get(instance.definition.name, instance.definition.version);
  }

  start(name: string, input: JsonValue, options: StartOptions = {}): WorkflowInstance {
    if (options.idempotencyKey !== undefined) {
      const existing = this.store.byIdempotencyKey(options.idempotencyKey);
      if (existing !== undefined) {
        return this.store.load(existing);
      }
    }
    if (!isJson(input)) {
      throw new WorkflowError('invalid_input', 'a workflow input must be JSON');
    }
    const definition = this.options.definitions.get(name, options.version);
    const id = options.id ?? this.ids.next('wf');
    if (this.store.find(id) !== undefined) {
      throw new WorkflowError('duplicate_instance', `instance ${id} already exists`);
    }
    const instance = newInstance(id, definition, input, this.options.clock.now(), options.idempotencyKey ?? null);
    this.save(instance);
    this.record(instance, 'workflow.started', { workflow: definition.name, version: definition.version });
    this.metrics.increment('workflows.started');
    return this.store.load(id);
  }

  get(id: string): WorkflowInstance {
    return this.store.load(id);
  }

  history(id: string): HistoryEvent[] {
    this.store.load(id);
    return this.store.history(id);
  }

  /** The instances with work due now, oldest first. */
  due(): WorkflowInstance[] {
    const now = this.options.clock.now();
    return this.store
      .list()
      .filter((instance) => (instance.status === 'running' || instance.status === 'compensating') && (instance.wakeAt === null || instance.wakeAt <= now));
  }

  /** Does every unit of work that is due, until none is; returns how many units it did. */
  async runUntilIdle(): Promise<number> {
    let units = 0;
    for (;;) {
      const due = this.due();
      if (due.length === 0) {
        return units;
      }
      for (const instance of due) {
        await this.advance(instance);
        units += 1;
        if (units >= MAX_UNITS_PER_RUN) {
          throw new Error(`runUntilIdle did ${units} units of work without settling`);
        }
      }
    }
  }

  private async advance(instance: WorkflowInstance): Promise<void> {
    const definition = this.definitionOf(instance);
    if (instance.status === 'compensating') {
      await this.compensateNext(instance, definition);
      return;
    }
    const step = definition.steps[instance.cursor];
    if (step === undefined) {
      this.complete(instance);
      return;
    }
    if (step.kind === 'wait') {
      this.reachWait(instance, step);
      return;
    }
    await this.attempt(instance, definition, step);
  }

  private complete(instance: WorkflowInstance): void {
    const last = instance.steps[instance.steps.length - 1];
    instance.output = last?.output ?? null;
    instance.wakeAt = null;
    moveTo(instance, 'completed');
    this.save(instance);
    this.record(instance, 'workflow.completed', {});
    this.metrics.increment('workflows.completed');
  }

  private reachWait(instance: WorkflowInstance, step: WaitStep): void {
    const state = instance.steps[instance.cursor];
    if (state === undefined) {
      return;
    }
    if (step.signal in instance.signals) {
      this.completeStep(instance, instance.signals[step.signal] ?? null);
      return;
    }
    state.status = 'waiting';
    moveTo(instance, 'waiting');
    this.save(instance);
    this.record(instance, 'step.waiting', { step: step.name, signal: step.signal });
  }

  private completeStep(instance: WorkflowInstance, output: JsonValue): void {
    const state = instance.steps[instance.cursor];
    if (state === undefined) {
      return;
    }
    state.status = 'completed';
    state.output = clone(output);
    state.error = null;
    state.completedAt = this.options.clock.now();
    instance.completed.push(state.name);
    instance.cursor += 1;
    instance.wakeAt = null;
    moveTo(instance, 'running');
    this.save(instance);
    this.record(instance, 'step.completed', { step: state.name, attempt: state.attempts });
    this.metrics.increment('steps.completed');
  }

  private async attempt(instance: WorkflowInstance, definition: WorkflowDefinition, step: TaskStep): Promise<void> {
    const state = instance.steps[instance.cursor];
    if (state === undefined) {
      return;
    }
    const policy = retryOf(definition, step);
    let input: JsonValue;
    try {
      input = resolveInput(step.input, { input: instance.input, outputs: outputsOf(instance), signals: instance.signals });
    } catch (error) {
      state.attempts += 1;
      this.failStep(instance, definition, step.name, messageOf(error));
      return;
    }
    state.attempts += 1;
    state.input = clone(input);
    this.record(instance, 'step.started', { step: step.name, attempt: state.attempts });
    const outcome = await runAttempt(
      this.options.handlers.get(step.handler),
      input,
      { instanceId: instance.id, workflow: definition.name, step: step.name, attempt: state.attempts, now: this.options.clock.now() },
      policy,
      this.options.clock,
      step.timeoutMs,
    );
    switch (outcome.kind) {
      case 'completed':
        this.completeStep(instance, outcome.output);
        return;
      case 'retry':
        state.error = outcome.error;
        instance.wakeAt = this.options.clock.now() + outcome.delayMs;
        this.save(instance);
        this.record(instance, 'step.retrying', { step: step.name, attempt: state.attempts, delayMs: outcome.delayMs, error: outcome.error });
        this.metrics.increment('steps.retried');
        return;
      case 'failed':
        this.failStep(instance, definition, step.name, outcome.error);
        return;
    }
  }

  /**
   * A step that failed for good fails its instance, or, when a completed step declares a compensation, starts
   * undoing the completed steps instead.
   */
  private failStep(instance: WorkflowInstance, definition: WorkflowDefinition, stepName: string, error: string): void {
    const state = instance.steps.find((candidate) => candidate.name === stepName);
    if (state !== undefined) {
      state.status = 'failed';
      state.error = error;
    }
    instance.error = error;
    instance.failedStep = stepName;
    instance.wakeAt = null;
    const compensating = hasCompensations(definition, instance);
    if (compensating) {
      instance.compensation = beginSummary(error, stepName);
    }
    moveTo(instance, compensating ? 'compensating' : 'failed');
    this.save(instance);
    this.record(instance, 'step.failed', { step: stepName, attempt: state?.attempts ?? 0, error });
    if (compensating) {
      this.record(instance, 'workflow.compensating', { reason: error, failedStep: stepName });
      return;
    }
    this.record(instance, 'workflow.failed', { step: stepName, error });
    this.metrics.increment('workflows.failed');
  }

  /**
   * One unit of compensating: passes over the completed steps that declare no compensation, then makes one
   * attempt of the next compensation. With every completed step handled, the instance ends compensated, or
   * cancelled when a cancel started it.
   */
  private async compensateNext(instance: WorkflowInstance, definition: WorkflowDefinition): Promise<void> {
    const summary = instance.compensation;
    if (summary === null) {
      throw new WorkflowError('invalid_record', `instance ${instance.id} is compensating with no compensation recorded`);
    }
    for (;;) {
      const name = nextToHandle(instance);
      if (name === null) {
        this.finishCompensation(instance);
        return;
      }
      const step = compensableStep(definition, name);
      if (step !== null) {
        await this.compensate(instance, definition, step);
        return;
      }
      summary.skipped.push(name);
      this.save(instance);
      this.record(instance, 'compensation.skipped', { step: name });
    }
  }

  private async compensate(instance: WorkflowInstance, definition: WorkflowDefinition, step: CompensableStep): Promise<void> {
    const summary = instance.compensation;
    if (summary === null) {
      return;
    }
    const state = stepState(instance, step.name);
    state.compensationAttempts += 1;
    const attempt = state.compensationAttempts;
    this.record(instance, 'compensation.started', { step: step.name, attempt });
    const outcome = await runAttempt(
      this.options.handlers.get(step.compensate),
      { input: state.input, output: state.output, reason: summary.reason },
      { instanceId: instance.id, workflow: definition.name, step: step.name, attempt, now: this.options.clock.now() },
      compensationPolicy(definition, step),
      this.options.clock,
    );
    switch (outcome.kind) {
      case 'completed':
        summary.compensated.push(step.name);
        instance.wakeAt = null;
        this.save(instance);
        this.record(instance, 'compensation.completed', { step: step.name, attempt });
        this.metrics.increment('compensations.completed');
        return;
      case 'retry':
        instance.wakeAt = this.options.clock.now() + outcome.delayMs;
        this.save(instance);
        this.record(instance, 'compensation.retrying', { step: step.name, attempt, delayMs: outcome.delayMs, error: outcome.error });
        return;
      case 'failed':
        summary.failed = step.name;
        instance.wakeAt = null;
        moveTo(instance, 'compensation_failed');
        this.save(instance);
        this.record(instance, 'compensation.failed', { step: step.name, attempt, error: outcome.error });
        this.record(instance, 'workflow.compensation_failed', { step: step.name, error: outcome.error });
        this.metrics.increment('compensations.failed');
        return;
    }
  }

  private finishCompensation(instance: WorkflowInstance): void {
    const cancelled = instance.compensation?.failedStep === null;
    instance.wakeAt = null;
    moveTo(instance, cancelled ? 'cancelled' : 'compensated');
    this.save(instance);
    if (cancelled) {
      this.record(instance, 'workflow.cancelled', {});
      this.metrics.increment('workflows.cancelled');
    } else {
      this.record(instance, 'workflow.compensated', {});
      this.metrics.increment('workflows.compensated');
    }
  }

  /**
   * Delivers a signal. An instance waiting on it moves on; a running one keeps it for the wait step that
   * will need it. A finished instance, or one waiting on another signal, refuses it.
   */
  signal(id: string, name: string, payload: JsonValue = null): WorkflowInstance {
    const instance = this.store.load(id);
    if (!isJson(payload)) {
      throw new WorkflowError('invalid_signal', 'a signal payload must be JSON');
    }
    if (instance.status !== 'running' && instance.status !== 'waiting') {
      throw new WorkflowError('not_waiting', `instance ${id} is ${instance.status}`);
    }
    const definition = this.definitionOf(instance);
    const step = definition.steps[instance.cursor];
    if (instance.status === 'waiting' && (step?.kind !== 'wait' || step.signal !== name)) {
      throw new WorkflowError('not_waiting', `instance ${id} is not waiting for ${name}`);
    }
    instance.signals[name] = clone(payload);
    this.record(instance, 'signal.received', { signal: name });
    if (instance.status === 'waiting') {
      this.completeStep(instance, payload);
    } else {
      this.save(instance);
    }
    return this.store.load(id);
  }

  /**
   * Cancels a running or waiting instance; one that is compensating or has finished refuses. When a completed
   * step declares a compensation, the instance compensates first and ends cancelled once that is done.
   */
  cancel(id: string): WorkflowInstance {
    const instance = this.store.load(id);
    if (instance.status !== 'running' && instance.status !== 'waiting') {
      throw new WorkflowError('not_cancellable', `instance ${id} is ${instance.status}`);
    }
    instance.wakeAt = null;
    if (hasCompensations(this.definitionOf(instance), instance)) {
      instance.compensation = beginSummary(CANCELLED, null);
      moveTo(instance, 'compensating');
      this.save(instance);
      this.record(instance, 'workflow.compensating', { reason: CANCELLED, failedStep: null });
      return this.store.load(id);
    }
    moveTo(instance, 'cancelled');
    this.save(instance);
    this.record(instance, 'workflow.cancelled', {});
    this.metrics.increment('workflows.cancelled');
    return this.store.load(id);
  }
}
