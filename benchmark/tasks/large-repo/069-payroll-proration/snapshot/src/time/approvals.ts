import { PayError } from '../errors.js';
import type { Payroll } from '../payroll.js';
import type { PayPeriod } from '../calendar/periods.js';
import { addDays, checkDate, weekday } from '../util/dates.js';
import { isEmployedOn } from '../model/employee.js';

export type WeekStatus = 'open' | 'submitted' | 'approved' | 'rejected';

export interface WeekRecord {
  readonly employee: string;
  /** The Monday the week starts. */
  readonly week: string;
  status: WeekStatus;
  hours: number;
  note: string | null;
}

/** The sign-off of hourly employees' weeks: submitted by the employee, approved or rejected by a manager. */
export class TimesheetApprovals {
  private readonly weeks = new Map<string, WeekRecord>();

  constructor(private readonly payroll: Payroll) {}

  private key(employee: string, week: string): string {
    return `${employee}|${week}`;
  }

  private monday(week: string): string {
    const day = checkDate(week);
    if (weekday(day) !== 0) {
      throw new PayError('invalid_date', `${week} is not a Monday`);
    }
    return day;
  }

  status(employee: string, week: string): WeekRecord {
    const monday = this.monday(week);
    return this.weeks.get(this.key(employee, monday)) ?? { employee, week: monday, status: 'open', hours: 0, note: null };
  }

  /** Submits a week with the hours logged in it; a rejected week can be submitted again. */
  submit(employee: string, week: string): WeekRecord {
    this.payroll.employee(employee);
    const current = this.status(employee, week);
    if (current.status === 'submitted' || current.status === 'approved') {
      throw new PayError('invalid_state', `${employee}'s week of ${current.week} is already ${current.status}`);
    }
    const hours = this.payroll.timesheets.between(employee, current.week, addDays(current.week, 6)).reduce((total, entry) => total + entry.hours, 0);
    const record: WeekRecord = { employee, week: current.week, status: 'submitted', hours, note: null };
    this.weeks.set(this.key(employee, current.week), record);
    return record;
  }

  approve(employee: string, week: string): WeekRecord {
    const record = this.status(employee, week);
    if (record.status !== 'submitted') {
      throw new PayError('invalid_state', `${employee}'s week of ${record.week} is ${record.status}, not submitted`);
    }
    record.status = 'approved';
    return record;
  }

  reject(employee: string, week: string, note: string): WeekRecord {
    const record = this.status(employee, week);
    if (record.status !== 'submitted') {
      throw new PayError('invalid_state', `${employee}'s week of ${record.week} is ${record.status}, not submitted`);
    }
    if (note.trim() === '') {
      throw new PayError('invalid_input', 'a rejection says why');
    }
    record.status = 'rejected';
    record.note = note.trim();
    return record;
  }

  /** Weeks touching a period that hourly employees employed in them have not had approved. */
  outstanding(period: PayPeriod): WeekRecord[] {
    const out: WeekRecord[] = [];
    for (const employee of this.payroll.employedIn(period)) {
      const contract = this.payroll.contracts.on(employee.id, period.end);
      if (contract?.kind !== 'hourly') {
        continue;
      }
      for (let week = addDays(period.start, -weekday(period.start)); week <= period.end; week = addDays(week, 7)) {
        const employedThatWeek = [0, 1, 2, 3, 4, 5, 6].some((offset) => isEmployedOn(employee, addDays(week, offset)));
        const record = this.status(employee.id, week);
        if (employedThatWeek && record.status !== 'approved') {
          out.push(record);
        }
      }
    }
    return out;
  }
}
