import type { Subject } from './principals.js';

/** A role given to a subject on a scope (a resource) and everything below it. */
export interface Binding {
  readonly id: string;
  readonly role: string;
  readonly subject: Subject;
  readonly scope: string;
  /** When it stops granting; `null` for never. */
  readonly expiresAt: number | null;
  /** An expression that must be true for the binding to grant; `null` for always. */
  readonly condition: string | null;
  readonly createdAt: number;
}

export interface BindingInput {
  role: string;
  subject: Subject;
  scope: string;
  expiresAt?: number | null;
  condition?: string | null;
}

export function isActive(binding: Binding, now: number): boolean {
  return binding.expiresAt === null || now < binding.expiresAt;
}

/** Oldest first; ids break ties. */
export function compareBindings(a: { createdAt: number; id: string }, b: { createdAt: number; id: string }): number {
  return a.createdAt - b.createdAt || a.id.localeCompare(b.id, 'en', { numeric: true });
}

export function describeBinding(binding: Binding): string {
  const until = binding.expiresAt === null ? '' : ` until ${new Date(binding.expiresAt).toISOString()}`;
  const when = binding.condition === null ? '' : ` when ${binding.condition}`;
  return `${binding.id}: ${binding.role} to ${binding.subject.kind} ${binding.subject.id} on ${binding.scope}${until}${when}`;
}
