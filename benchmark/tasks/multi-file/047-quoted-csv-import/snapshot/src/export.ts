import type { Contact } from './contacts.js';

export const EXPORT_HEADER = ['email', 'first_name', 'last_name', 'phone', 'company', 'tags'] as const;

/**
 * The contacts as a CSV file in the importer's own format, so an export can be imported back: one row per
 * contact in the order given, tags joined with `;`.
 */
export function contactsToCsv(contacts: readonly Contact[]): string {
  const rows = contacts.map((contact) => [
    contact.email,
    contact.firstName,
    contact.lastName,
    contact.phone,
    contact.company,
    contact.tags.join(';'),
  ]);
  return [[...EXPORT_HEADER], ...rows].map((fields) => fields.join(',')).join('\n');
}
