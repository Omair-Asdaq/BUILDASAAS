# api-query

- `buildQuery(params)` turns a record into a query string: `buildQuery({ b: 2, a: 'x' })` is
  `?a=x&b=2`. Keys are sorted; `null` and `undefined` are left out; an array repeats its key.
- `parseQuery(query)` is the inverse for strings.
- `listInvoicesUrl(base, filters)` is the URL of the invoice list with `page`, `per_page`, `q`,
  `archived` and `tag` parameters.
