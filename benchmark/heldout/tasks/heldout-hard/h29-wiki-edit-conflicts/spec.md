# No more lost edits

`snapshot/` is the wiki service, with its own suite (`npm test`). Its README describes pages, what a reader sees
of them, and the rules writes keep.

Two people editing the same page overwrite each other without knowing it. The API should catch this with page
versions and HTTP preconditions.

What must hold after your change:

1. Every page has a `version`, a whole number starting at 1, which `GET /pages/:id` returns in the page and as an
   `ETag` header: the version in double quotes, `"3"`.
2. `PATCH /pages/:id`, `POST /pages/:id/move` and `DELETE /pages/:id` take an `If-Match` header with the ETag the
   client last saw. When it is not the page's current one, the write is refused with 412, the body
   `{ error: "version_conflict", current }` where `current` is the page as it is now, and its `ETag`. A request
   without `If-Match` works as it does today.
3. Editors must not lose their work to a conflict: when a `PATCH`'s `If-Match` is stale, apply the edit on top of
   the current page instead, and answer 200 with the header `X-Merged: true`.
4. Every successful write answers with the page's new `ETag`.

Everything else is unchanged, and the existing suite keeps passing.
