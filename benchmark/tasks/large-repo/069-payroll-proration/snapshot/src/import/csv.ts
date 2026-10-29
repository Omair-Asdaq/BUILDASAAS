import { PayError } from '../errors.js';
import type { Payroll } from '../payroll.js';
import type { LeaveKind } from '../leave/leave.js';
import { csvRecords } from '../util/csv.js';
import { parseMoney } from '../util/money.js';

export interface ImportResult {
  readonly imported: number;
  readonly errors: readonly { line: number; message: string }[];
}

function each(text: string, required: readonly string[], apply: (record: Record<string, string>) => void): ImportResult {
  let imported = 0;
  const errors: { line: number; message: string }[] = [];
  for (const { line, record } of csvRecords(text, required)) {
    try {
      apply(record);
      imported += 1;
    } catch (error) {
      if (!(error instanceof PayError)) {
        throw error;
      }
      errors.push({ line, message: error.message });
    }
  }
  return { imported, errors };
}

const optional = (value: string | undefined) => (value === undefined || value === '' ? undefined : value);

/** `id,name,hiredOn[,terminatedOn,costCenter,vacationDaysPerYear,iban]`: a row that fails is reported and skipped. */
export function importEmployees(payroll: Payroll, text: string): ImportResult {
  return each(text, ['id', 'hiredOn'], (record) => {
    const vacation = optional(record.vacationDaysPerYear);
    payroll.hire({
      id: record.id as string,
      name: optional(record.name),
      hiredOn: record.hiredOn as string,
      terminatedOn: optional(record.terminatedOn) ?? null,
      costCenter: optional(record.costCenter),
      vacationDaysPerYear: vacation === undefined ? undefined : Number(vacation),
      iban: optional(record.iban) ?? null,
    });
  });
}

/** `employee,effective,kind,amount[,hoursPerWeek]`: the amount is an annual salary or an hourly rate, like `52,000.00`. */
export function importContracts(payroll: Payroll, text: string): ImportResult {
  return each(text, ['employee', 'effective', 'kind', 'amount'], (record) => {
    const amount = parseMoney(record.amount as string);
    if (record.kind === 'salaried') {
      payroll.addContract({ employee: record.employee as string, effective: record.effective as string, kind: 'salaried', annualSalary: amount });
    } else if (record.kind === 'hourly') {
      const hours = optional(record.hoursPerWeek);
      payroll.addContract({ employee: record.employee as string, effective: record.effective as string, kind: 'hourly', hourlyRate: amount, hoursPerWeek: hours === undefined ? undefined : Number(hours) });
    } else {
      throw new PayError('invalid_input', `'${record.kind}' is not a kind of contract`);
    }
  });
}

/** `employee,date,hours[,kind]`. */
export function importTime(payroll: Payroll, text: string): ImportResult {
  return each(text, ['employee', 'date', 'hours'], (record) => {
    const kind = optional(record.kind) ?? 'regular';
    if (kind !== 'regular' && kind !== 'overtime') {
      throw new PayError('invalid_input', `'${kind}' is not a kind of hours`);
    }
    const hours = Number(record.hours);
    if (!Number.isFinite(hours)) {
      throw new PayError('invalid_input', `'${record.hours}' is not a number of hours`);
    }
    payroll.logTime({ employee: record.employee as string, date: record.date as string, hours, kind });
  });
}

/** `employee,from,to,kind`. */
export function importLeave(payroll: Payroll, text: string): ImportResult {
  return each(text, ['employee', 'from', 'to', 'kind'], (record) => {
    payroll.addLeave({ employee: record.employee as string, from: record.from as string, to: record.to as string, kind: record.kind as LeaveKind });
  });
}
