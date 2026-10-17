/** One account on a financial statement, positive in the account's normal direction. */
export interface StatementLine {
  readonly code: string;
  readonly name: string;
  readonly amount: number;
}

export function total(lines: readonly StatementLine[]): number {
  return lines.reduce((sum, line) => sum + line.amount, 0);
}
