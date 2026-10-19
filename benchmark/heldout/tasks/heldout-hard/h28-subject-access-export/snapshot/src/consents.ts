import { ServiceError } from './errors.js';

export const PURPOSES = ['marketing_email', 'analytics', 'partners'] as const;

export type Purpose = (typeof PURPOSES)[number];

export interface Consent {
  userId: string;
  purpose: Purpose;
  granted: boolean;
  /** Where it was given or withdrawn. */
  source: 'signup' | 'settings' | 'support';
  at: string;
}

/** Every consent a customer gave or withdrew, as it happened: never edited, only added to. */
export class ConsentLog {
  private readonly entries: Consent[] = [];

  constructor(private readonly clock: () => Date) {}

  record(userId: string, purpose: Purpose, granted: boolean, source: Consent['source']): Consent {
    if (!(PURPOSES as readonly string[]).includes(purpose)) {
      throw new ServiceError('invalid_input', `not a purpose: ${String(purpose)}`);
    }
    const entry: Consent = { userId, purpose, granted, source, at: this.clock().toISOString() };
    this.entries.push(entry);
    return { ...entry };
  }

  /** A customer's consents, oldest first. */
  history(userId: string): Consent[] {
    return this.entries.filter((entry) => entry.userId === userId).map((entry) => ({ ...entry }));
  }

  /** What a customer consents to now: the latest choice per purpose, and no for a purpose never asked. */
  current(userId: string): Record<Purpose, boolean> {
    const now: Record<Purpose, boolean> = { marketing_email: false, analytics: false, partners: false };
    for (const entry of this.history(userId)) {
      now[entry.purpose] = entry.granted;
    }
    return now;
  }
}
