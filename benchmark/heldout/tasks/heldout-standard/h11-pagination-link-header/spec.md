# Pagination links

The snapshot is a TypeScript package (`"type": "module"`). Create `src/links.ts` and export:

    export function paginationLinks(baseUrl: string, page: number, perPage: number, total: number): string

The rules the acceptance suite checks, exactly:

1. Pages are numbered from 1, and the last page is `max(1, ceil(total / perPage))`.
2. The header lists these links, in this order, each only when it applies: `first` and `prev` when `page > 1`;
   `next` and `last` when `page` is below the last page. `first` is page 1, `prev` is `page - 1`, `next` is
   `page + 1`, `last` is the last page.
3. Each link is `<URL>; rel="NAME"`, and links are joined by `, `. With no links the header is `""`.
4. A link's URL is `baseUrl` with the query parameters `page` and `per_page` removed wherever they were, then
   `page=N&per_page=M` appended at the end. Every other parameter stays exactly as written, in its order —
   nothing is decoded or re-encoded. `baseUrl` has no `#fragment`.
5. `page` and `perPage` must be integers of at least 1, `total` an integer of at least 0, and `page` at most the
   last page; anything else throws a `RangeError`.
