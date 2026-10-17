import { ManualClock } from '../clock.js';
import { WorkflowService } from '../service.js';
import { MemoryStore } from '../store/store.js';
import type { WorkflowStore } from '../store/store.js';

/** A service on a manual clock over a store of its own (or the one given): what the suites build on. */
export function testService(store: WorkflowStore = new MemoryStore(), clock = new ManualClock(0)): { service: WorkflowService; clock: ManualClock; store: WorkflowStore } {
  return { service: new WorkflowService({ store, clock }), clock, store };
}
