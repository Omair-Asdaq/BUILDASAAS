import { AuditError } from './errors.js';
import { isCategory, type AuditRecord, type Category } from './events.js';

export interface Query {
  readonly tenant?: string;
  readonly actor?: string;
  readonly subject?: string;
  readonly category?: Category;
  /** `user.` matches `user.login` and `user.logout`. */
  readonly actionPrefix?: string;
  /** Records at or after this time. */
  readonly from?: number;
  /** Records at or before this time. */
  readonly to?: number;
  /** true: only records an active legal hold matches; false: only records none matches. */
  readonly held?: boolean;
  /** Records after this id: the `next` of the page before. */
  readonly after?: string;
  /** 1 to 500; 100 by default. */
  readonly limit?: number;
}

export interface Page {
  readonly records: AuditRecord[];
  /** The id to pass as `after` for the next page; null on the last page. */
  readonly next: string | null;
}

export const DEFAULT_LIMIT = 100;

export function validateQuery(query: Query): void {
  if (query.limit !== undefined && (!Number.isInteger(query.limit) || query.limit < 1 || query.limit > 500)) {
    throw new AuditError('invalid_query', `a page holds 1 to 500 records, not ${String(query.limit)}`);
  }
  if (query.category !== undefined && !isCategory(query.category)) {
    throw new AuditError('invalid_query', `there is no category '${String(query.category)}'`);
  }
  if (query.from !== undefined && query.to !== undefined && query.from > query.to) {
    throw new AuditError('invalid_query', 'from is after to');
  }
}

export function matchesQuery(record: AuditRecord, query: Query, isHeld: (record: AuditRecord) => boolean = () => false): boolean {
  return (
    (query.tenant === undefined || record.tenant === query.tenant) &&
    (query.actor === undefined || record.actor === query.actor) &&
    (query.subject === undefined || record.subject === query.subject) &&
    (query.category === undefined || record.category === query.category) &&
    (query.actionPrefix === undefined || record.action.startsWith(query.actionPrefix)) &&
    (query.from === undefined || record.at >= query.from) &&
    (query.to === undefined || record.at <= query.to) &&
    (query.held === undefined || isHeld(record) === query.held)
  );
}

/** The matching records, oldest first, a page at a time. */
export function runQuery(
  records: readonly AuditRecord[],
  query: Query,
  isHeld: (record: AuditRecord) => boolean = () => false,
): Page {
  validateQuery(query);
  const limit = query.limit ?? DEFAULT_LIMIT;
  const after = query.after;
  const matching = records.filter(
    (record) => (after === undefined || record.id > after) && matchesQuery(record, query, isHeld),
  );
  const page = matching.slice(0, limit);
  return { records: page, next: matching.length > limit ? page[page.length - 1].id : null };
}
