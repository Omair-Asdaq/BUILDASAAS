# room-bookings

A booking book for meeting rooms.

- `Range` is `{ start, end }` in minutes since midnight. Ranges are **half-open**: a range includes its
  `start` minute and excludes its `end` minute, so 09:00-10:00 is `{ start: 540, end: 600 }` and ends
  exactly when 10:00-11:00 begins.
- `overlaps(a, b)` is true when the two ranges share at least one minute.
- `new BookingBook()`; `book(booking)` adds a booking or throws a `RangeError` (invalid range) or a
  `ConflictError` (it overlaps a booking of the same room); `conflicts(room, range)` lists the bookings
  of `room` that overlap `range`; `list(room)` lists a room's bookings by start time.
