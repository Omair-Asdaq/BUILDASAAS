import type { WorkflowDefinition } from '../definition/types.js';
import { retryOf } from '../definition/types.js';
import type { WorkflowInstance } from '../runtime/instance.js';

const MARKS: Record<string, string> = { pending: ' ', waiting: '~', completed: 'x', failed: '!' };

/** A definition as text, one line per step, and, given an instance, where that instance is. */
export function diagram(definition: WorkflowDefinition, instance?: WorkflowInstance): string {
  const lines = [`${definition.name} v${definition.version}`];
  definition.steps.forEach((step, index) => {
    const state = instance?.steps[index];
    const mark = state === undefined ? '' : `[${MARKS[state.status] ?? '?'}] `;
    const pointer = instance !== undefined && instance.cursor === index && instance.status !== 'completed' ? ' <-' : '';
    const detail =
      step.kind === 'wait'
        ? `wait for ${step.signal}`
        : `${step.handler}${retryOf(definition, step).maxAttempts > 1 ? `, up to ${retryOf(definition, step).maxAttempts} attempts` : ''}`;
    lines.push(`  ${index + 1}. ${mark}${step.name}: ${detail}${pointer}`);
  });
  return lines.join('\n');
}
