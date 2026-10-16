# Back-to-back bookings are refused

`snapshot/` is a small room-booking library: `src/ranges.ts` defines time ranges, `src/bookings.ts` the
booking book, `src/bookings.test.ts` is its existing suite, and `README.md` documents the API.

The report:

> Room A is booked 09:00-10:00. Booking it 10:00-11:00 throws a `ConflictError`, although the first
> meeting ends when the second begins. Booking it 10:01-11:00 works.

What must hold after your change:

1. A range is **half-open**, as `README.md` says: it includes its start minute and excludes its end
   minute. Two ranges overlap exactly when they share at least one minute, so ranges that only touch
   (one's `end` equals the other's `start`) do not overlap, in either order.
2. `overlaps`, `conflicts` and `book` all follow rule 1. Ranges that do share a minute — a partial
   overlap of a single minute, one range inside another, identical ranges — still conflict, and `book`
   still throws a `ConflictError` listing them.
3. Bookings in different rooms never conflict. An invalid range (not integers, or `start >= end`) is
   still refused with a `RangeError`.
4. Keep the public API: `Range`, `isValidRange`, `overlaps`, `formatRange`, `Booking`, `ConflictError`
   and `BookingBook` keep their names and signatures, and the existing suite keeps passing.

The hidden acceptance suite is applied after your change. A fix that special-cases its inputs will not
pass it. State which line you changed and why.
