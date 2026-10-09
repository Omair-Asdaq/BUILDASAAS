# Deleted records must not appear over HTTP

The JSON API in the snapshot serves every record, including soft-deleted ones.

1. `GET /records/:id` returns `404` for a soft-deleted record.
2. `GET /records` omits soft-deleted records.
3. `DELETE /records/:id` marks the record deleted and returns `204`; a second delete is `404`.
