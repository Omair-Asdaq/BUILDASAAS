# Concurrent edits over the API overwrite each other

`src/api.ts` serves documents over HTTP: `createApi(docs)` returns `handle(request)`. `GET` already
sends an `etag` header, but `PUT` ignores `if-match`, so two clients editing the same document silently
overwrite each other.

What must hold:

1. A document's ETag is its version in double quotes: version 3 is `"3"`.
2. `PUT /documents/:id` without an `if-match` header is `428`, and nothing changes.
3. With `if-match` different from the document's current ETag it is `412`, with the body
   `{ currentVersion }`, and nothing changes.
4. With `if-match` equal to the current ETag, the body is replaced, the version goes up by exactly 1,
   and the response is `200` with the updated document and its new `etag` header.
5. An unknown document is `404` for `GET` and `PUT`. `GET /documents/:id` stays `200` with the document
   and its `etag` header.
6. Keep the exported types and `createApi`'s signature.

The acceptance suite is hidden.
