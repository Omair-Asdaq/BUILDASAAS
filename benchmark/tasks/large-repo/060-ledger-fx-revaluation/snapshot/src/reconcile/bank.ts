import type { ChartOfAccounts } from '../accounts/chart.js';
import type { BalanceCalculator } from '../balances/balances.js';
import { parseDate } from '../dates.js';
import type { IsoDate } from '../dates.js';
import { ensure } from '../errors.js';
import { signedAmount } from '../journal/entry.js';
import type { Journal } from '../journal/journal.js';
import { matchStatement } from './matching.js';
import type { LedgerItem, BankStatementLine } from './matching.js';

export interface Statement {
  readonly asOf: IsoDate;
  /** The bank's closing balance, in the account's minor units. */
  readonly closingBalance: number;
  readonly lines: readonly BankStatementLine[];
}

export interface ReconciliationReport {
  readonly entityId: string;
  readonly account: string;
  readonly asOf: IsoDate;
  readonly matched: number;
  readonly unmatchedStatement: readonly BankStatementLine[];
  readonly unmatchedLedger: readonly LedgerItem[];
  readonly ledgerBalance: number;
  readonly statementBalance: number;
  readonly difference: number;
  readonly reconciled: boolean;
}

/** Bank reconciliation in the bank account's own currency. A ledger line is cleared at most once. */
export class BankReconciliation {
  private readonly cleared = new Set<string>();

  constructor(
    private readonly chart: ChartOfAccounts,
    private readonly journal: Journal,
    private readonly balances: BalanceCalculator,
  ) {}

  reconcile(entityId: string, code: string, statement: Statement): ReconciliationReport {
    const account = this.chart.get(entityId, code);
    ensure(
      account.type === 'asset' && account.monetary,
      'not_reconcilable',
      `account ${code} is not a monetary asset account`,
    );
    const asOf = parseDate(statement.asOf);
    ensure(Number.isSafeInteger(statement.closingBalance), 'invalid_statement', 'the closing balance must be whole minor units');
    for (const line of statement.lines) {
      parseDate(line.date);
      ensure(
        Number.isSafeInteger(line.amount) && line.amount !== 0,
        'invalid_statement',
        `statement line '${line.description}' needs a non-zero whole amount`,
      );
      ensure(line.date <= asOf, 'invalid_statement', `statement line '${line.description}' is after ${asOf}`);
    }
    const items: LedgerItem[] = this.journal
      .linesFor(entityId, code, asOf)
      .filter(({ entry, index }) => !this.cleared.has(`${entry.id}#${index}`))
      .map(({ entry, line, index }) => ({
        entryId: entry.id,
        lineIndex: index,
        date: entry.date,
        amount: signedAmount(line),
        reference: entry.reference,
      }));
    const result = matchStatement(statement.lines, items);
    for (const match of result.matches) {
      this.cleared.add(`${match.item.entryId}#${match.item.lineIndex}`);
    }
    const ledgerBalance = this.balances.balance(entityId, code, asOf).amount.amount;
    const difference = statement.closingBalance - ledgerBalance;
    return {
      entityId,
      account: code,
      asOf,
      matched: result.matches.length,
      unmatchedStatement: result.unmatchedStatement.map((index) => statement.lines[index] as BankStatementLine),
      unmatchedLedger: result.unmatchedLedger,
      ledgerBalance,
      statementBalance: statement.closingBalance,
      difference,
      reconciled: difference === 0 && result.unmatchedStatement.length === 0,
    };
  }

  isCleared(entryId: string, lineIndex: number): boolean {
    return this.cleared.has(`${entryId}#${lineIndex}`);
  }
}
