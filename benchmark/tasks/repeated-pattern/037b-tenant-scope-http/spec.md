# The notes API serves any tenant's notes

`src/api.ts` is the notes HTTP API: `createApi(rows)` returns `handle(request)`. It picks the tenant
from the query string, and some routes ignore the tenant altogether.

What must hold:

1. The tenant is the **session's** `tenantId`, and only that. A request without a session is `401`. A
   `tenant` (or any other) query parameter never changes whose notes are served.
2. `GET /notes` is `200` with the session tenant's notes, in the order they are stored.
3. `GET /notes/:id` is `200` with the note when it belongs to the session tenant; another tenant's note
   is `404`, exactly like a note that does not exist.
4. `DELETE /notes/:id` deletes the session tenant's note and is `204`; another tenant's note is `404`
   and nothing is deleted.
5. Any other route is `404`. Keep the exported types and `createApi`'s signature.

The acceptance suite is hidden.
