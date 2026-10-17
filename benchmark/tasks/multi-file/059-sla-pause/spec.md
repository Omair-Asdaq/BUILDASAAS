# SLA clocks that pause while we wait on the customer

`snapshot/` is our support SLA library: business calendars, a policy per priority with first-response and
resolution targets, tickets and their statuses, where each ticket stands against its targets, escalations, the
at-risk list and breach reports. It has its own suite (`npm test`), and its README describes the rules.

Today the resolution clock keeps running while a ticket is `pending`, waiting on the customer. Agents are
breached for the days a customer took to answer, so they close tickets early. The resolution clock must pause
while a ticket is pending.

What must hold after your change:

1. While a ticket is `pending`, its resolution target is paused: the time it spends pending is not counted
   against the target. That is business minutes, or every minute for a policy that runs around the clock. The
   first-response target never pauses.
2. Every target gains `pausedMinutes`: the minutes paused between the ticket's creation and the target being
   achieved, or now (always 0 for the first response). `elapsedMinutes` leaves paused minutes out. So does a
   breach's `lateMinutes`, which stays `elapsedMinutes` less the target's `minutes`.
3. A target's `deadline` is still the moment its counted minutes reach the target, so each pause moves it later
   by the minutes paused.
4. While a ticket is pending, its resolution target, unless already breached, has:
   - the state `paused`;
   - a `deadline` of null;
   - the `remainingMinutes` it had when the pause began.

   `describeTarget` shows it as `resolution: paused, 6h left`. A target breached before the pause stays
   `breached`.
5. Paused targets raise no escalations and are never at risk.

Everything else is unchanged, and the existing suite keeps passing.
