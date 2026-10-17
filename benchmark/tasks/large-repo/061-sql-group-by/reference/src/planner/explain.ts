import type { QueryPlan } from './plan.js';

/** The pipeline as lines, in the order the steps run. */
export function explainPlan(plan: QueryPlan): string[] {
  const lines: string[] = [];
  for (const step of plan.steps) {
    switch (step.kind) {
      case 'scan': {
        const source = plan.sources[step.source];
        lines.push(source === undefined ? 'Scan ?' : source.name === source.table ? `Scan ${source.table}` : `Scan ${source.table} AS ${source.name}`);
        break;
      }
      case 'join': {
        const source = plan.sources[step.source];
        const name = source === undefined ? '?' : source.name === source.table ? source.table : `${source.table} AS ${source.name}`;
        lines.push(`Join ${step.join === 'left' ? 'LEFT' : 'INNER'} ${name} ON ${step.text}`);
        break;
      }
      case 'filter':
        lines.push(`Filter ${step.text}`);
        break;
      case 'aggregate':
        lines.push(`Aggregate group=[${step.texts.join(', ')}]`);
        break;
      case 'having':
        lines.push(`Having ${step.text}`);
        break;
      case 'project':
        lines.push(`Project ${step.columns.map((column) => column.name).join(', ')}`);
        break;
      case 'sort':
        lines.push(`Sort ${step.keys.map((key) => key.text + (key.descending ? ' DESC' : '')).join(', ')}`);
        break;
      case 'distinct':
        lines.push('Distinct');
        break;
      case 'limit':
        lines.push(`Limit ${step.text}`);
        break;
    }
  }
  return lines;
}
