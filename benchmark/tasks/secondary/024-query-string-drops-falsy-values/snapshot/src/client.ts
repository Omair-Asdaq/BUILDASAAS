import { buildQuery } from './query.js';

export interface ListFilters {
  page?: number;
  perPage?: number;
  search?: string;
  archived?: boolean;
  tags?: readonly string[];
}

export function listInvoicesUrl(base: string, filters: ListFilters): string {
  const query = buildQuery({
    page: filters.page,
    per_page: filters.perPage,
    q: filters.search,
    archived: filters.archived,
    tag: filters.tags,
  });
  return `${base.replace(/\/+$/, '')}/invoices${query}`;
}
