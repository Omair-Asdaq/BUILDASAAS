# Page 0 and `archived=false` vanish from the URL

`snapshot/` is a small API-client helper: `src/query.ts` builds and parses query strings, `src/client.ts`
builds the invoice-list URL with it, `src/query.test.ts` is the existing suite, and `README.md`
documents the API.

The report:

> `listInvoicesUrl(base, { page: 0, archived: false })` gives `.../invoices` with no query at all: the
> first page and the `archived=false` filter are lost. And a search for `R&D` returns everything,
> because the URL ends `?q=R&D`.

What must hold after your change:

1. Keys are written in ascending order, as today. `null` and `undefined` values are left out. Every
   other value is kept — including `0`, `false` and the empty string (written `q=`).
2. Keys and values are encoded with `encodeURIComponent`; a number or a boolean is turned into text with
   `String(value)` first.
3. An array writes its key once per item, in order (`tag=a&tag=b`); an empty array writes nothing.
4. With no parameter left the result is the empty string; otherwise it is `?` and the parts joined by
   `&`.
5. `parseQuery(buildQuery(params))` gives back every string value of `params` (an array of two or more
   items comes back as an array).
6. `listInvoicesUrl` follows these rules. Keep the public API (`QueryScalar`, `QueryValue`,
   `buildQuery`, `parseQuery`, `ListFilters`, `listInvoicesUrl`), and the existing suite keeps passing.

The hidden acceptance suite is applied after your change. A fix that special-cases its inputs will not
pass it. State which line you changed and why.
