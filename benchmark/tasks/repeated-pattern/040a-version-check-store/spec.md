# Concurrent edits overwrite each other

`src/documents.ts` stores documents with a version number. `update` takes the version the caller last
saw, but ignores it, so two people editing the same document silently overwrite each other.

What must hold:

1. `update(id, body, expectedVersion)` applies only when `expectedVersion` equals the document's
   current version. Then the body is replaced, the version goes up by exactly 1, and the updated
   document is returned.
2. When `expectedVersion` is different, `update` throws `VersionConflictError` whose `current` is the
   document's current version, and the document is unchanged.
3. `update` of a document that does not exist returns `null`.
4. `get(id)` returns the document or `null`; `create(id, body)` stores a new document at version 1, as
   today.
5. Keep the public surface (`Doc`, `VersionConflictError`, `DocumentStore`).

The acceptance suite is hidden.
