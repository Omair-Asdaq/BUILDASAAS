# Soft-deleted rows must not be readable

`rows` holds soft-deleted rows (`deleted_at` set) beside live ones. Reads currently return both.

1. `getById` returns a deleted row as `null`.
2. `list` excludes deleted rows.
3. Nothing is physically removed, and a deleted row keeps its `deleted_at`.
