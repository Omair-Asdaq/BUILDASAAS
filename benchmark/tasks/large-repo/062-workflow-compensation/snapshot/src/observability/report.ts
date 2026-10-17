import type { Metrics } from './metrics.js';
import { countByStatus } from '../query/queries.js';
import type { WorkflowStore } from '../store/store.js';

/** A plain-text operations report: instances by status, then every counter. */
export function operationsReport(store: WorkflowStore, metrics: Metrics): string {
  const lines = ['Instances'];
  for (const [status, count] of Object.entries(countByStatus(store))) {
    lines.push(`  ${status.padEnd(22)} ${String(count).padStart(5)}`);
  }
  lines.push('Counters');
  const snapshot = metrics.snapshot();
  const names = Object.keys(snapshot);
  if (names.length === 0) {
    lines.push('  (none)');
  }
  for (const name of names) {
    lines.push(`  ${name.padEnd(22)} ${String(snapshot[name]).padStart(5)}`);
  }
  const started = metrics.get('workflows.started');
  if (started > 0) {
    const share = (metrics.get('workflows.completed') / started) * 100;
    lines.push(`Completed ${share.toFixed(1)}% of ${started} started`);
  }
  return lines.join('\n');
}
