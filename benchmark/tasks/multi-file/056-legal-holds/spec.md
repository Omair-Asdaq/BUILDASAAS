# Legal holds that retention cannot sweep away

`snapshot/` is our audit log: records of who did what, queries a page at a time, retention per category with a
sweep that deletes what is no longer kept, the right to be forgotten, exports and digests. It has its own suite
(`npm test`), and its README describes the rules.

Legal has asked us to stop destroying evidence. When litigation, an audit or an investigation starts, they need
to freeze the matching records: the retention sweep must not delete them, and forgetting a person must not
redact them, until the hold is released.

What must hold after your change:

1. `AuditLog#placeHold({ id, reason, by, tenant?, subject?, category?, from?, to? })` places a hold.
   - The hold matches a record when every criterion given matches it: the same tenant, the same subject, the
     same category, and a time `at` with `from <= at <= to` (either end may be given alone).
   - It returns `{ id, reason, criteria, placedBy, placedAt, releasedBy: null, releasedAt: null }`, where
     `criteria` holds only the criteria given.
   - It records an `admin` record: the hold's tenant as tenant, or `platform` without one; `by` as actor;
     action `hold.placed`; the hold's id as subject; and details `{ reason }`.
   - It is refused with `invalid_hold` for an id that is not lowercase letters, digits and dashes starting with
     a letter, a blank reason, no criterion at all, a category that is not one of the log's, or `from` after
     `to`; and with `duplicate_hold` for an id any hold has used, released or not.
2. `AuditLog#releaseHold(id, by)` releases a hold: it sets `releasedBy` and `releasedAt`, returns the hold, and
   records an `admin` record as placing does, with action `hold.released` and no details. An unknown id is
   refused with `unknown_hold`; a hold already released, with `hold_released`.
3. `AuditLog#holds()` lists every hold, released ones included, in the order they were placed.
   `AuditLog#holdsOf(recordId)` gives the ids of the active holds that match the record, sorted; an unknown
   record is refused with `unknown_record`.
4. A hold is active from when it is placed until it is released. A record that an active hold matches is:
   - never deleted by a sweep. The sweep report gains `held`, how many expired records it kept for that reason,
     and `heldBy`, for each hold, how many of those it matches. `describeSweep` then ends with
     `; held <held> (<hold> <count>, …)`, holds sorted by id: `swept 1 record (auth 1); held 2 (alice-dsar 1,
     litigation-acme 2)`, or `swept nothing; held 2 (…)`. Without held records it reads as today.
   - never redacted by `forget`. Its report gains `held`: the ids, in record order, of the records it would
     have redacted but left for that reason.
5. `query` takes `held: true` for only the records some active hold matches, and `held: false` for only those
   none matches.

Everything else is unchanged (the records a hold writes are records like any other), and the existing suite
keeps passing.
