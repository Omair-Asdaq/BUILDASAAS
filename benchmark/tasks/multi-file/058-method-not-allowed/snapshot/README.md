# router

Our HTTP router: patterns, middleware, mounted routers and URLs for named routes, without a server.
`handle(request)` answers a request object with a response object.

## Modules

- `src/http.ts` — requests, responses and their helpers.
- `src/headers.ts` — header names in any case.
- `src/query.ts` — query strings.
- `src/path.ts` — route patterns.
- `src/routes.ts` — the route table, and URLs for named routes.
- `src/middleware.ts` — request ids, logging, CORS and method override.
- `src/negotiate.ts` — picking a content type from `Accept`.
- `src/router.ts` — `Router`, the entry point.
- `src/describe.ts` — the routes as a table.

## Rules

- Patterns: `/users/:id(\d+)/files/*path`. Static segments, `:name` params with an optional regular expression
  for the segment, and a last `*name` for the rest of the path. A trailing slash is ignored. Params are
  percent-decoded, and a bad encoding is a 400.
- Routes are tried in the order added; the first whose method (or `all`) and pattern match answers. Mounted
  routers are tried before this router's routes: a mount owns every path under its prefix, which it sees
  without the prefix.
- A path no route answers is a 404 with `{ "error": "not_found", "path": … }`.
- Middleware runs in the order added, the first outermost, around routing; the router's own responses pass
  through it too.
- A handler may throw `HttpError` to answer with its status; its message is shown for a status below 500. Any
  other error is a bare 500, reported to `onError`.
- Every response gets `content-length`: the body's length in UTF-8 bytes.
- Header names are lower case in requests and responses.

## Tests

`npm test` runs `src/router.test.ts`.
