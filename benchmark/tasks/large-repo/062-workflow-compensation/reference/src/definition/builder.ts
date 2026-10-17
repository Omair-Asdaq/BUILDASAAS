import { WorkflowError } from '../errors.js';
import type { InputMapping } from '../io/input-mapping.js';
import type { RetryPolicy, StepDefinition, WorkflowDefinition } from './types.js';

export interface TaskOptions {
  input?: InputMapping;
  retry?: RetryPolicy;
  timeoutMs?: number;
  /** The handler that undoes the step. */
  compensate?: string;
  compensationRetry?: RetryPolicy;
}

/** A fluent way to write a definition: `workflow('trip').task('book-hotel', 'hotel.book').build()`. */
export class WorkflowBuilder {
  private readonly steps: StepDefinition[] = [];
  private versionNumber = 1;
  private defaultRetry: RetryPolicy | undefined;

  constructor(private readonly name: string) {}

  version(version: number): this {
    this.versionNumber = version;
    return this;
  }

  retry(policy: RetryPolicy): this {
    this.defaultRetry = policy;
    return this;
  }

  task(name: string, handler: string, options: TaskOptions = {}): this {
    this.steps.push({
      kind: 'task',
      name,
      handler,
      ...(options.input === undefined ? {} : { input: options.input }),
      ...(options.retry === undefined ? {} : { retry: options.retry }),
      ...(options.timeoutMs === undefined ? {} : { timeoutMs: options.timeoutMs }),
      ...(options.compensate === undefined ? {} : { compensate: options.compensate }),
      ...(options.compensationRetry === undefined ? {} : { compensationRetry: options.compensationRetry }),
    });
    return this;
  }

  wait(name: string, signal: string): this {
    this.steps.push({ kind: 'wait', name, signal });
    return this;
  }

  build(): WorkflowDefinition {
    if (this.steps.length === 0) {
      throw new WorkflowError('invalid_definition', `workflow ${this.name} has no steps`);
    }
    return {
      name: this.name,
      version: this.versionNumber,
      steps: [...this.steps],
      ...(this.defaultRetry === undefined ? {} : { defaultRetry: this.defaultRetry }),
    };
  }
}

export function workflow(name: string): WorkflowBuilder {
  return new WorkflowBuilder(name);
}
