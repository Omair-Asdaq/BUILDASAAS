import type { ChartOfAccounts } from '../accounts/chart.js';
import { periodOf } from '../dates.js';
import { functionalTotals } from '../journal/entry.js';
import type { Journal } from '../journal/journal.js';
import type { PeriodCalendar } from '../periods/calendar.js';

export interface IntegrityProblem {
  readonly entryId: string;
  readonly problem: string;
}

/**
 * What must always be true of an entity's books, checked from the journal: every entry balances and is dated
 * in a period that exists, every line's account exists, and reversal links point both ways.
 */
export function checkIntegrity(
  journal: Journal,
  chart: ChartOfAccounts,
  calendar: PeriodCalendar,
  entityId: string,
): IntegrityProblem[] {
  const problems: IntegrityProblem[] = [];
  for (const entry of journal.list(entityId)) {
    const { debit, credit } = functionalTotals(entry.lines);
    if (debit !== credit) {
      problems.push({ entryId: entry.id, problem: `debits ${debit} and credits ${credit} differ` });
    }
    if (entry.period !== periodOf(entry.date)) {
      problems.push({ entryId: entry.id, problem: `dated ${entry.date} but filed in ${entry.period}` });
    }
    if (calendar.status(entityId, entry.period) === 'absent') {
      problems.push({ entryId: entry.id, problem: `period ${entry.period} does not exist` });
    }
    for (const line of entry.lines) {
      if (chart.find(entityId, line.account) === undefined) {
        problems.push({ entryId: entry.id, problem: `account ${line.account} does not exist` });
      }
    }
    if (entry.reverses !== null && journal.find(entry.reverses)?.reversedBy !== entry.id) {
      problems.push({ entryId: entry.id, problem: `reverses ${entry.reverses}, which does not point back` });
    }
    if (entry.reversedBy !== null && journal.find(entry.reversedBy)?.reverses !== entry.id) {
      problems.push({ entryId: entry.id, problem: `reversed by ${entry.reversedBy}, which does not point back` });
    }
  }
  return problems;
}
