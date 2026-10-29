import { WorkflowError } from '../errors.js';
import type { InstanceStatus, WorkflowInstance } from './instance.js';

/** The moves an instance's status may make. A finished instance never moves again. */
const MOVES: Readonly<Record<InstanceStatus, readonly InstanceStatus[]>> = {
  running: ['running', 'waiting', 'completed', 'failed', 'cancelled', 'compensating'],
  waiting: ['running', 'cancelled', 'compensating'],
  completed: [],
  failed: [],
  cancelled: [],
  compensating: ['compensated', 'cancelled', 'compensation_failed'],
  compensated: [],
  compensation_failed: [],
};

export function canMove(from: InstanceStatus, to: InstanceStatus): boolean {
  return MOVES[from].includes(to);
}

export function moveTo(instance: WorkflowInstance, to: InstanceStatus): void {
  if (!canMove(instance.status, to)) {
    throw new WorkflowError('invalid_record', `instance ${instance.id} cannot go from ${instance.status} to ${to}`);
  }
  instance.status = to;
}
