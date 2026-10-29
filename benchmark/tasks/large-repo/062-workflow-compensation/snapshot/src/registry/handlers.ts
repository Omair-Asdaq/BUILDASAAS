import { WorkflowError } from '../errors.js';
import type { JsonValue } from '../json.js';

/** What a handler is told about the call it is serving. */
export interface StepContext {
  readonly instanceId: string;
  readonly workflow: string;
  readonly step: string;
  /** 1 for the first attempt. */
  readonly attempt: number;
  readonly now: number;
}

export type Handler = (input: JsonValue, context: StepContext) => JsonValue | Promise<JsonValue>;

export class HandlerRegistry {
  private readonly handlers = new Map<string, Handler>();

  register(name: string, handler: Handler): void {
    if (this.handlers.has(name)) {
      throw new WorkflowError('duplicate_handler', `handler ${name} is already registered`);
    }
    this.handlers.set(name, handler);
  }

  has(name: string): boolean {
    return this.handlers.has(name);
  }

  get(name: string): Handler {
    const handler = this.handlers.get(name);
    if (handler === undefined) {
      throw new WorkflowError('unknown_handler', `no handler named ${name}`);
    }
    return handler;
  }

  names(): string[] {
    return [...this.handlers.keys()].sort();
  }
}
