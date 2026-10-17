import type { Decision } from '../engine/decision.js';
import type { Explanation } from '../engine/explain.js';

/** A table of rows as fixed-width text. */
export function table(rows: readonly (readonly string[])[]): string {
  const widths: number[] = [];
  for (const row of rows) {
    row.forEach((cell, index) => {
      widths[index] = Math.max(widths[index] ?? 0, cell.length);
    });
  }
  return rows.map((row) => row.map((cell, index) => cell.padEnd(widths[index] ?? 0)).join('  ').trimEnd()).join('\n');
}

export function decisionLine(principal: string, action: string, resource: string, decision: Decision): string {
  return `${decision.allowed ? 'ALLOW' : 'DENY '} ${principal} ${action} ${resource} (${decision.reason}${decision.bindingId === undefined ? '' : ` via ${decision.bindingId}`})`;
}

/** An explanation as a table: one row per binding considered. */
export function explanationTable(explanation: Explanation): string {
  const rows = [['binding', 'role', 'scope', 'subject', 'outcome']];
  for (const item of explanation.considered) {
    rows.push([item.bindingId, item.role, item.scope, `${item.subject.kind}:${item.subject.id}`, item.outcome]);
  }
  return `${explanation.decision.allowed ? 'allowed' : 'refused'}: ${explanation.decision.reason}\n${table(rows)}`;
}
