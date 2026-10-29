import type { WorkflowDefinition } from './types.js';
import { retryOf } from './types.js';
import { parseMapping } from '../io/input-mapping.js';

export interface LintWarning {
  readonly step: string | null;
  readonly message: string;
}

/**
 * Advice about a definition that is valid but probably not what was meant: task steps with no retry, a
 * timeout shorter than the first retry delay, outputs nothing reads, and two waits on the same signal.
 */
export function lintDefinition(definition: WorkflowDefinition): LintWarning[] {
  const warnings: LintWarning[] = [];
  const read = new Set<string>();
  const signals = new Map<string, string>();
  for (const step of definition.steps) {
    if (step.kind === 'wait') {
      const other = signals.get(step.signal);
      if (other !== undefined) {
        warnings.push({ step: step.name, message: `waits on ${step.signal}, as ${other} already does: one signal completes only one wait` });
      }
      signals.set(step.signal, step.name);
      continue;
    }
    const policy = retryOf(definition, step);
    if (policy.maxAttempts === 1) {
      warnings.push({ step: step.name, message: 'is never retried' });
    }
    if (step.timeoutMs !== undefined && policy.maxAttempts > 1 && step.timeoutMs < policy.initialDelayMs) {
      warnings.push({ step: step.name, message: `times out after ${step.timeoutMs} ms, before its first retry is due` });
    }
    if (step.input !== undefined) {
      for (const path of parseMapping(step.input)) {
        if (path.step !== null) {
          read.add(path.step);
        }
      }
    }
  }
  const last = definition.steps[definition.steps.length - 1]?.name;
  for (const step of definition.steps) {
    if (step.kind === 'task' && step.name !== last && !read.has(step.name)) {
      warnings.push({ step: step.name, message: 'has an output no later step reads' });
    }
  }
  return warnings;
}
