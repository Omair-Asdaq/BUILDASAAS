import { parseMapping } from '../io/input-mapping.js';
import type { WorkflowDefinition } from './types.js';

export interface DataFlow {
  /** Per step: the earlier steps whose output its input reads. */
  readonly reads: Readonly<Record<string, readonly string[]>>;
  /** Per step: the later steps that read its output. */
  readonly readBy: Readonly<Record<string, readonly string[]>>;
  /** Per step: the signals its input reads. */
  readonly signals: Readonly<Record<string, readonly string[]>>;
}

/** Which step feeds which, from the steps' input mappings. Wait steps read nothing. */
export function dataFlow(definition: WorkflowDefinition): DataFlow {
  const reads: Record<string, string[]> = {};
  const readBy: Record<string, string[]> = {};
  const signals: Record<string, string[]> = {};
  for (const step of definition.steps) {
    reads[step.name] = [];
    readBy[step.name] = [];
    signals[step.name] = [];
  }
  for (const step of definition.steps) {
    if (step.kind !== 'task' || step.input === undefined) {
      continue;
    }
    for (const path of parseMapping(step.input)) {
      if (path.root === 'steps' && path.step !== null && !reads[step.name]?.includes(path.step)) {
        reads[step.name]?.push(path.step);
        readBy[path.step]?.push(step.name);
      }
      if (path.root === 'signals' && path.keys[0] !== undefined && !signals[step.name]?.includes(path.keys[0])) {
        signals[step.name]?.push(path.keys[0]);
      }
    }
  }
  return { reads, readBy, signals };
}

/** Steps whose output no later step reads, the last step excepted: often a sign the mapping is wrong. */
export function unreadOutputs(definition: WorkflowDefinition): string[] {
  const flow = dataFlow(definition);
  const last = definition.steps[definition.steps.length - 1]?.name;
  return definition.steps
    .filter((step) => step.kind === 'task' && step.name !== last && (flow.readBy[step.name] ?? []).length === 0)
    .map((step) => step.name);
}
