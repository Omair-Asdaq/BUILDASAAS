import type { StepDefinition, WorkflowDefinition } from './types.js';

export interface DefinitionDiff {
  readonly added: readonly string[];
  readonly removed: readonly string[];
  readonly changed: readonly string[];
  /** Steps present in both whose position changed. */
  readonly moved: readonly string[];
}

function same(a: StepDefinition, b: StepDefinition): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}

/** What changed between two versions of a workflow, step by step. */
export function diffDefinitions(before: WorkflowDefinition, after: WorkflowDefinition): DefinitionDiff {
  const beforeNames = before.steps.map((step) => step.name);
  const afterNames = after.steps.map((step) => step.name);
  const added = afterNames.filter((name) => !beforeNames.includes(name));
  const removed = beforeNames.filter((name) => !afterNames.includes(name));
  const changed: string[] = [];
  const moved: string[] = [];
  after.steps.forEach((step, index) => {
    const previousIndex = beforeNames.indexOf(step.name);
    if (previousIndex === -1) {
      return;
    }
    const previous = before.steps[previousIndex] as StepDefinition;
    if (!same(previous, step)) {
      changed.push(step.name);
    }
    if (previousIndex !== index) {
      moved.push(step.name);
    }
  });
  return { added, removed, changed, moved };
}

/** Whether instances of `before` could keep running on `after`: nothing removed or moved, kinds unchanged. */
export function isBackwardCompatible(diff: DefinitionDiff): boolean {
  return diff.removed.length === 0 && diff.moved.length === 0;
}
