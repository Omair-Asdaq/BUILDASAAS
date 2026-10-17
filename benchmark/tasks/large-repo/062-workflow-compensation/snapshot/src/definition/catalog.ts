import type { WorkflowDefinition } from './types.js';
import { retryOf } from './types.js';

/** Every definition as Markdown: a section per workflow version, a table of its steps. */
export function catalog(definitions: readonly WorkflowDefinition[]): string {
  const sections = [...definitions]
    .sort((a, b) => a.name.localeCompare(b.name) || a.version - b.version)
    .map((definition) => {
      const rows = definition.steps.map((step, index) => {
        if (step.kind === 'wait') {
          return `| ${index + 1} | ${step.name} | wait | signal \`${step.signal}\` | — |`;
        }
        const policy = retryOf(definition, step);
        const retry = policy.maxAttempts === 1 ? 'none' : `${policy.maxAttempts} attempts, ${policy.backoff}`;
        return `| ${index + 1} | ${step.name} | task | \`${step.handler}\` | ${retry} |`;
      });
      return [`## ${definition.name} v${definition.version}`, '', '| # | Step | Kind | Does | Retry |', '|---|---|---|---|---|', ...rows].join('\n');
    });
  return sections.join('\n\n');
}
