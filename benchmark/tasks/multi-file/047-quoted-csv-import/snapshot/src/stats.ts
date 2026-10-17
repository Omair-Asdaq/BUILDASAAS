import type { Contact } from './contacts.js';

export interface Count {
  readonly key: string;
  readonly count: number;
}

/** Most first, then by key. */
function ranked(counts: Map<string, number>): Count[] {
  return [...counts.entries()]
    .map(([key, count]) => ({ key, count }))
    .sort((a, b) => b.count - a.count || (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
}

/** How many contacts carry each tag. */
export function tagCounts(contacts: readonly Contact[]): Count[] {
  const counts = new Map<string, number>();
  for (const contact of contacts) {
    for (const tag of contact.tags) {
      counts.set(tag, (counts.get(tag) ?? 0) + 1);
    }
  }
  return ranked(counts);
}

/** How many contacts share each email domain. */
export function domainCounts(contacts: readonly Contact[]): Count[] {
  const counts = new Map<string, number>();
  for (const contact of contacts) {
    const domain = contact.email.slice(contact.email.lastIndexOf('@') + 1);
    counts.set(domain, (counts.get(domain) ?? 0) + 1);
  }
  return ranked(counts);
}

export type ProfileField = 'firstName' | 'lastName' | 'phone' | 'company';

/** The emails of contacts missing any of `fields`, sorted. */
export function incomplete(contacts: readonly Contact[], fields: readonly ProfileField[]): string[] {
  return contacts
    .filter((contact) => fields.some((field) => contact[field] === ''))
    .map((contact) => contact.email)
    .sort();
}
