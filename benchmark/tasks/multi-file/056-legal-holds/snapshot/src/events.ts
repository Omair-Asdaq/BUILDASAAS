import { AuditError } from './errors.js';

export const CATEGORIES = ['auth', 'billing', 'admin', 'data_access'] as const;
export type Category = (typeof CATEGORIES)[number];

export type Detail = string | number | boolean;

export interface AuditInput {
  readonly tenant: string;
  /** Who did it. */
  readonly actor: string;
  /** `user.login`: a noun and a verb. */
  readonly action: string;
  readonly category: Category;
  /** What it was done to: a user, an invoice, a setting. */
  readonly subject: string;
  readonly details?: Readonly<Record<string, Detail>>;
}

export interface AuditRecord {
  readonly id: string;
  readonly at: number;
  readonly tenant: string;
  readonly actor: string;
  readonly action: string;
  readonly category: Category;
  readonly subject: string;
  readonly details: Readonly<Record<string, Detail>>;
}

const TENANT = /^[a-z][a-z0-9-]*$/;
const ACTION = /^[a-z][a-z_]*(\.[a-z][a-z_]*)+$/;

export function isCategory(value: string): value is Category {
  return (CATEGORIES as readonly string[]).includes(value);
}

/** Refuses an event the log cannot store; the message names every problem. */
export function validateInput(input: AuditInput): void {
  const problems: string[] = [];
  if (!TENANT.test(input.tenant)) {
    problems.push(`tenant '${input.tenant}' is not like acme`);
  }
  if (input.actor.trim() === '') {
    problems.push('the actor is empty');
  }
  if (!ACTION.test(input.action)) {
    problems.push(`action '${input.action}' is not like user.login`);
  }
  if (!isCategory(input.category)) {
    problems.push(`category '${String(input.category)}' is not one of ${CATEGORIES.join(', ')}`);
  }
  if (input.subject.trim() === '') {
    problems.push('the subject is empty');
  }
  for (const [key, value] of Object.entries(input.details ?? {})) {
    if (!['string', 'number', 'boolean'].includes(typeof value)) {
      problems.push(`detail '${key}' is not a string, number or boolean`);
    }
  }
  if (problems.length > 0) {
    throw new AuditError('invalid_event', problems.join('; '));
  }
}

/** `2026-03-14T09:00:00.000Z acme alice user.login (auth) on alice`. */
export function describeRecord(record: AuditRecord): string {
  return `${new Date(record.at).toISOString()} ${record.tenant} ${record.actor} ${record.action} (${record.category}) on ${record.subject}`;
}
