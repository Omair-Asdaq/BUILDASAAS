import type { Contact } from './contacts.js';
import { csvField } from './csv.js';

export const EXPORT_HEADER = ['email', 'first_name', 'last_name', 'phone', 'company', 'tags', 'notes'] as const;

/**
 * The contacts as a CSV file in the importer's own format, so an export can be imported back: one row per
 * contact in the order given, tags joined with `;`, every field quoted when it needs to be.
 */
export function contactsToCsv(contacts: readonly Contact[]): string {
  const rows = contacts.map((contact) => [
    contact.email,
    contact.firstName,
    contact.lastName,
    contact.phone,
    contact.company,
    contact.tags.join(';'),
    contact.notes,
  ]);
  return [[...EXPORT_HEADER], ...rows].map((fields) => fields.map(csvField).join(',')).join('\n');
}
