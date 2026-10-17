# Cancel or move one occurrence of a recurring booking

`snapshot/` is our meeting-room booking service. A booking is one-off or recurring: daily or weekly, ending
after a count or at a date. Every occurrence must fall within the room's opening hours and be free. The
service lists a room's agenda, renders it, finds free slots, and exports a booking as an iCalendar file. It
has its own suite (`npm test`), and its README describes the rules.

Today the only way to skip one standup is to cancel the whole series. People want to cancel or move a single
occurrence.

What must hold after your change:

1. `BookingService` gains two methods, and both return the booking:
   - `cancelOccurrence(bookingId, occurrenceStart)` cancels one occurrence of a recurring booking;
   - `moveOccurrence(bookingId, occurrenceStart, newStart)` moves one to a new start, keeping its duration.

   An occurrence is named by the start the series gives it, its *original start*, even after it was moved.
2. These refusals throw `BookingError` and change nothing:
   - `unknown_booking`;
   - `already_cancelled`: the booking is cancelled, or that occurrence already was;
   - `not_recurring`: a one-off booking;
   - `not_an_occurrence`: `occurrenceStart` is not the original start of one of the series' occurrences;
   - `in_the_past`: the occurrence's current start, or the new start of a move, is not after now;
   - `outside_hours`: when moving, the new slot is not within opening hours;
   - `conflict`: when moving, the new slot overlaps any other occurrence, including the rest of the same
     series. Overlapping only the occurrence's own current slot is fine.
3. A cancelled occurrence is gone from the agenda, and its slot is free for other bookings. It still counts
   towards the series' `count`, so the series is not extended.
4. A moved occurrence:
   - is in the agenda at its new time, in time order. It appears in any window that holds its new start, even
     when its original start falls outside that window;
   - frees its old slot;
   - can be moved again or cancelled, by its original start.

   Each agenda entry gains `originalStart`, the start the series gives it. It differs from `start` only for a
   moved occurrence.
5. In the rendered agenda, a moved occurrence's line ends with two spaces and `(moved from <original start>)`,
   for example `  09:15-09:45  Standup (ana)  (moved from 2026-03-18T09:00)`.
6. In the iCalendar export:
   - the series' VEVENT gets one `EXDATE:<original start>` line per cancelled occurrence, in time order, right
     after its `RRULE` line;
   - each moved occurrence becomes a VEVENT of its own after the series', in order of original start. Its
     lines are `BEGIN:VEVENT`, `UID:` (the series' UID), `RECURRENCE-ID:<original start>`, `DTSTART:`,
     `DTEND:`, `SUMMARY:`, `LOCATION:` and `END:VEVENT`;
   - a cancelled occurrence that had been moved has an `EXDATE` and no VEVENT of its own.
7. The owner is notified:
   - with kind `occurrence_cancelled`, text `Cancelled <title> on <start>`;
   - with kind `occurrence_moved`, text `Moved <title> from <start> to <new start>`.

   `<start>` is the occurrence's start at that moment (its new start, if it was moved). Times are written as
   `2026-03-18T09:00`.

Everything else is unchanged, and the existing suite keeps passing.
