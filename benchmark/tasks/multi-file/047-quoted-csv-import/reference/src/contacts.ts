import type { CleanRecord } from './validate.js';

export interface Contact {
  readonly email: string;
  readonly firstName: string;
  readonly lastName: string;
  readonly phone: string;
  readonly company: string;
  readonly tags: readonly string[];
  readonly notes: string;
}

export type Outcome = 'created' | 'updated' | 'unchanged';

function sameContact(a: Contact, b: Contact): boolean {
  return (
    a.firstName === b.firstName &&
    a.lastName === b.lastName &&
    a.phone === b.phone &&
    a.company === b.company &&
    a.notes === b.notes &&
    a.tags.join(';') === b.tags.join(';')
  );
}

/** Contacts keyed by email. */
export class ContactStore {
  private readonly contacts = new Map<string, Contact>();

  get(email: string): Contact | undefined {
    return this.contacts.get(email.trim().toLowerCase());
  }

  /** Every contact, sorted by email. */
  all(): Contact[] {
    return [...this.contacts.values()].sort((a, b) => (a.email < b.email ? -1 : a.email > b.email ? 1 : 0));
  }

  /**
   * Creates the contact, or merges the record into it: a non-empty value replaces the stored one, an empty
   * value keeps it, and tags are added to the stored ones.
   */
  upsert(record: CleanRecord): Outcome {
    const existing = this.contacts.get(record.email);
    if (existing === undefined) {
      this.contacts.set(record.email, { ...record, tags: [...record.tags] });
      return 'created';
    }
    const pick = (incoming: string, stored: string): string => (incoming === '' ? stored : incoming);
    const merged: Contact = {
      email: existing.email,
      firstName: pick(record.firstName, existing.firstName),
      lastName: pick(record.lastName, existing.lastName),
      phone: pick(record.phone, existing.phone),
      company: pick(record.company, existing.company),
      tags: [...new Set([...existing.tags, ...record.tags])].sort(),
      notes: pick(record.notes, existing.notes),
    };
    if (sameContact(existing, merged)) {
      return 'unchanged';
    }
    this.contacts.set(record.email, merged);
    return 'updated';
  }
}
