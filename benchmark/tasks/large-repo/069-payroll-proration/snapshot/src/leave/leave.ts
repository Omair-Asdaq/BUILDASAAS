import { PayError } from '../errors.js';
import { checkDate, compareDates, overlap } from '../util/dates.js';

export type LeaveKind = 'vacation' | 'sick' | 'unpaid';

export interface LeaveRecord {
  readonly employee: string;
  readonly from: string;
  readonly to: string;
  readonly kind: LeaveKind;
}

/** Leave taken, by employee; one employee's records never overlap. */
export class LeaveBook {
  private readonly records: LeaveRecord[] = [];

  add(input: LeaveRecord): LeaveRecord {
    const from = checkDate(input.from);
    const to = checkDate(input.to);
    if (compareDates(to, from) < 0) {
      throw new PayError('invalid_input', 'leave ends before it starts');
    }
    if (!['vacation', 'sick', 'unpaid'].includes(input.kind)) {
      throw new PayError('invalid_input', `'${String(input.kind)}' is not a kind of leave`);
    }
    const clash = this.records.find((record) => record.employee === input.employee && overlap(record.from, record.to, from, to) !== null);
    if (clash !== undefined) {
      throw new PayError('invalid_input', `${input.employee} already has ${clash.kind} leave from ${clash.from} to ${clash.to}`);
    }
    const record: LeaveRecord = { employee: input.employee, from, to, kind: input.kind };
    this.records.push(record);
    return record;
  }

  all(): LeaveRecord[] {
    return [...this.records];
  }

  of(employee: string): LeaveRecord[] {
    return this.records.filter((record) => record.employee === employee).sort((a, b) => compareDates(a.from, b.from));
  }

  /** The parts of an employee's leave of a kind that fall from `from` to `to`. */
  within(employee: string, kind: LeaveKind, from: string, to: string): { from: string; to: string }[] {
    return this.of(employee)
      .filter((record) => record.kind === kind)
      .map((record) => overlap(record.from, record.to, from, to))
      .filter((part): part is { from: string; to: string } => part !== null);
  }

  /** Days of a kind of leave from `from` to `to`, counted by `count` (calendar or working days). */
  days(employee: string, kind: LeaveKind, from: string, to: string, count: (from: string, to: string) => number): number {
    return this.within(employee, kind, from, to).reduce((total, part) => total + count(part.from, part.to), 0);
  }
}
