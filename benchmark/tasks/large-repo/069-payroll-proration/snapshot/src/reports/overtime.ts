import type { Payroll } from '../payroll.js';
import { employedWithin } from '../model/employee.js';

/** Regular and overtime hours per hourly employee in a period, and overtime's share of their hours (whole percent). */
export function overtimeReport(payroll: Payroll, periodId: string): { employee: string; regular: number; overtime: number; share: number }[] {
  const period = payroll.period(periodId);
  const out: { employee: string; regular: number; overtime: number; share: number }[] = [];
  for (const employee of payroll.employedIn(period)) {
    const employed = employedWithin(employee, period.start, period.end);
    if (employed === null || payroll.contracts.on(employee.id, employed.to)?.kind !== 'hourly') {
      continue;
    }
    const hours = payroll.timesheets.hours(employee.id, employed.from, employed.to);
    const total = hours.regular + hours.overtime;
    out.push({ employee: employee.id, regular: hours.regular, overtime: hours.overtime, share: total === 0 ? 0 : Math.round((hours.overtime / total) * 100) });
  }
  return out;
}
