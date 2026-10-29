import { PayError } from '../errors.js';
import type { Payroll } from '../payroll.js';
import { formatMoney, sum } from '../util/money.js';

/** ISO 13616 check: country, check digits, and the mod-97 rule. */
export function isValidIban(iban: string): boolean {
  const compact = iban.replace(/\s+/g, '').toUpperCase();
  if (!/^[A-Z]{2}\d{2}[A-Z0-9]{10,30}$/.test(compact)) {
    return false;
  }
  const rearranged = compact.slice(4) + compact.slice(0, 4);
  let remainder = 0;
  for (const char of rearranged) {
    const value = /\d/.test(char) ? char : String(char.charCodeAt(0) - 55);
    for (const digit of value) {
      remainder = (remainder * 10 + Number(digit)) % 97;
    }
  }
  return remainder === 1;
}

/**
 * The payments file for a run: one line per payslip with net pay, then a total. `csv` writes
 * `employee,name,iban,amount`; `fixed` writes 10-character id, 30-character name, 34-character IBAN and a
 * 15-character amount in cents. Every paid employee needs a valid IBAN.
 */
export function bankFile(payroll: Payroll, runId: string, format: 'csv' | 'fixed' = 'csv'): string {
  const run = payroll.runs.get(runId);
  if (run.status === 'draft') {
    throw new PayError('invalid_state', `run ${run.id} is not approved`);
  }
  const payments = run.payslips.filter((slip) => slip.net > 0).map((slip) => ({ slip, employee: payroll.employee(slip.employee) }));
  const missing = payments.filter((payment) => payment.employee.iban === null || !isValidIban(payment.employee.iban));
  if (missing.length > 0) {
    throw new PayError('invalid_input', `no valid IBAN for ${missing.map((payment) => payment.employee.id).join(', ')}`);
  }
  const total = sum(payments.map((payment) => payment.slip.net));
  if (format === 'csv') {
    const lines = payments.map((payment) => `${payment.employee.id},"${payment.employee.name.replace(/"/g, '""')}",${(payment.employee.iban as string).replace(/\s+/g, '')},${formatMoney(payment.slip.net).replace(/,/g, '')}`);
    return ['employee,name,iban,amount', ...lines, `TOTAL,,${payments.length},${formatMoney(total).replace(/,/g, '')}`].join('\n') + '\n';
  }
  const lines = payments.map((payment) =>
    [payment.employee.id.padEnd(10).slice(0, 10), payment.employee.name.padEnd(30).slice(0, 30), (payment.employee.iban as string).replace(/\s+/g, '').padEnd(34), String(payment.slip.net).padStart(15, '0')].join(''),
  );
  return [...lines, `${'TOTAL'.padEnd(74)}${String(total).padStart(15, '0')}`].join('\n') + '\n';
}
