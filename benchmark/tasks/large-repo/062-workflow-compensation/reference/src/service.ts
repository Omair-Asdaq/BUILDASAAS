import { SystemClock } from './clock.js';
import type { Clock } from './clock.js';
import type { WorkflowDefinition } from './definition/types.js';
import type { JsonValue } from './json.js';
import { Metrics } from './observability/metrics.js';
import { DefinitionRegistry } from './registry/definitions.js';
import { HandlerRegistry } from './registry/handlers.js';
import type { Handler } from './registry/handlers.js';
import { Engine } from './runtime/engine.js';
import type { StartOptions } from './runtime/engine.js';
import type { HistoryEvent } from './runtime/history.js';
import type { WorkflowInstance } from './runtime/instance.js';
import { MemoryStore } from './store/store.js';
import type { WorkflowStore } from './store/store.js';

export interface ServiceOptions {
  store?: WorkflowStore;
  clock?: Clock;
}

/**
 * The engine with its registries, as one object. Handlers and definitions live in code, not in the store:
 * a service built over an existing store must register them again before it runs anything.
 */
export class WorkflowService {
  readonly handlers = new HandlerRegistry();
  readonly definitions = new DefinitionRegistry(this.handlers);
  readonly metrics = new Metrics();
  readonly store: WorkflowStore;
  readonly clock: Clock;
  private engineInstance: Engine | null = null;

  constructor(options: ServiceOptions = {}) {
    this.store = options.store ?? new MemoryStore();
    this.clock = options.clock ?? new SystemClock();
  }

  get engine(): Engine {
    if (this.engineInstance === null) {
      this.engineInstance = new Engine({
        store: this.store,
        definitions: this.definitions,
        handlers: this.handlers,
        clock: this.clock,
        metrics: this.metrics,
      });
    }
    return this.engineInstance;
  }

  handler(name: string, handler: Handler): this {
    this.handlers.register(name, handler);
    return this;
  }

  define(definition: WorkflowDefinition): WorkflowDefinition {
    return this.definitions.register(definition);
  }

  start(name: string, input: JsonValue, options: StartOptions = {}): WorkflowInstance {
    return this.engine.start(name, input, options);
  }

  run(): Promise<number> {
    return this.engine.runUntilIdle();
  }

  signal(id: string, name: string, payload: JsonValue = null): WorkflowInstance {
    return this.engine.signal(id, name, payload);
  }

  cancel(id: string): WorkflowInstance {
    return this.engine.cancel(id);
  }

  instance(id: string): WorkflowInstance {
    return this.engine.get(id);
  }

  history(id: string): HistoryEvent[] {
    return this.engine.history(id);
  }

  /** One line about where an instance is. */
  describe(id: string): string {
    const instance = this.instance(id);
    const name = `${instance.id} ${instance.definition.name} v${instance.definition.version}`;
    switch (instance.status) {
      case 'completed':
        return `${name}: completed`;
      case 'failed':
        return `${name}: failed at ${instance.failedStep ?? '?'} (${instance.error ?? 'no error'})`;
      case 'cancelled':
        return `${name}: cancelled`;
      case 'compensating':
        return `${name}: compensating (${instance.compensation?.reason ?? '?'})`;
      case 'compensated':
        return `${name}: compensated after ${instance.failedStep ?? '?'} failed (${instance.error ?? 'no error'})`;
      case 'compensation_failed':
        return `${name}: compensating ${instance.compensation?.failed ?? '?'} failed`;
      case 'waiting': {
        const step = instance.steps[instance.cursor];
        return `${name}: waiting at ${step?.name ?? '?'}`;
      }
      default: {
        const step = instance.steps[instance.cursor];
        return instance.wakeAt === null
          ? `${name}: running ${step?.name ?? '(finishing)'}`
          : `${name}: retrying ${step?.name ?? '?'} at ${instance.wakeAt}`;
      }
    }
  }
}
