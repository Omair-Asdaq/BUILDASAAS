import { PayError } from '../errors.js';
import { workingDays } from '../calendar/holidays.js';
import type { LeaveKind, LeaveRecord } from './leave.js';
import type { Payroll } from '../payroll.js';
import { checkDate, compareDates, overlap } from '../util/dates.js';
import { vacationBalance } from './vacation.js';

export type RequestStatus = 'pending' | 'approved' | 'rejected' | 'cancelled';

export interface LeaveRequest {
  readonly id: string;
  readonly employee: string;
  readonly from: string;
  readonly to: string;
  readonly kind: LeaveKind;
  /** Working days the request covers. */
  readonly days: number;
  status: RequestStatus;
}

/**
 * Leave asked for and decided. An approved request becomes leave in the payroll. Vacation may not take
 * the balance (as of the request's last day) below `-allowedOverdraw` days.
 */
export class LeaveRequests {
  private readonly requests = new Map<string, LeaveRequest>();
  private counter = 0;

  constructor(
    private readonly payroll: Payroll,
    private readonly allowedOverdraw = 0,
  ) {}

  request(input: { employee: string; from: string; to: string; kind: LeaveKind }): LeaveRequest {
    const employee = this.payroll.employee(input.employee);
    const from = checkDate(input.from);
    const to = checkDate(input.to);
    if (compareDates(to, from) < 0) {
      throw new PayError('invalid_input', 'leave ends before it starts');
    }
    if (compareDates(from, employee.hiredOn) < 0 || (employee.terminatedOn !== null && compareDates(to, employee.terminatedOn) > 0)) {
      throw new PayError('invalid_input', `${employee.id} is not employed for all of ${from}..${to}`);
    }
    const clash = this.pending(input.employee).find((other) => overlap(other.from, other.to, from, to) !== null);
    if (clash !== undefined) {
      throw new PayError('invalid_input', `${input.employee} already asked for ${clash.from}..${clash.to}`);
    }
    this.counter += 1;
    const request: LeaveRequest = { id: `LR-${this.counter}`, employee: input.employee, from, to, kind: input.kind, days: workingDays(this.payroll.company, from, to), status: 'pending' };
    this.requests.set(request.id, request);
    return request;
  }

  get(id: string): LeaveRequest {
    const request = this.requests.get(id);
    if (request === undefined) {
      throw new PayError('invalid_input', `no leave request ${id}`);
    }
    return request;
  }

  pending(employee?: string): LeaveRequest[] {
    return [...this.requests.values()].filter((request) => request.status === 'pending' && (employee === undefined || request.employee === employee));
  }

  approve(id: string): LeaveRecord {
    const request = this.get(id);
    if (request.status !== 'pending') {
      throw new PayError('invalid_state', `request ${id} is ${request.status}`);
    }
    if (request.kind === 'vacation') {
      const balance = vacationBalance(this.payroll, request.employee, request.to);
      if (balance.unused - request.days < -this.allowedOverdraw) {
        throw new PayError('invalid_state', `${request.employee} has ${balance.unused} vacation days for a ${request.days}-day request`);
      }
    }
    const record = this.payroll.addLeave({ employee: request.employee, from: request.from, to: request.to, kind: request.kind });
    request.status = 'approved';
    return record;
  }

  reject(id: string): LeaveRequest {
    const request = this.get(id);
    if (request.status !== 'pending') {
      throw new PayError('invalid_state', `request ${id} is ${request.status}`);
    }
    request.status = 'rejected';
    return request;
  }

  cancel(id: string): LeaveRequest {
    const request = this.get(id);
    if (request.status !== 'pending') {
      throw new PayError('invalid_state', `only a pending request can be cancelled; ${id} is ${request.status}`);
    }
    request.status = 'cancelled';
    return request;
  }
}
