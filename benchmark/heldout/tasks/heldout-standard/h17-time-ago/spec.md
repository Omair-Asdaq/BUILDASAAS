# "3 minutes ago"

The snapshot is a TypeScript package (`"type": "module"`). Create `src/ago.ts` and export:

    export function timeAgo(then: Date, now: Date): string

Let `d` be the whole number of seconds from `then` to `now` (rounded down). The rules the acceptance suite checks,
exactly, applied in this order:

1. `now` earlier than `then`: `in the future`.
2. `d < 45`: `just now`.
3. `d < 90`: `1 minute ago`.
4. `d < 45 × 60`: `N minutes ago`, N = d / 60 rounded half up.
5. `d < 90 × 60`: `1 hour ago`.
6. `d < 22 × 3600`: `N hours ago`, N = d / 3600 rounded half up.
7. `d < 36 × 3600`: `1 day ago`.
8. `d < 25 × 86400`: `N days ago`, N = d / 86400 rounded half up.
9. Otherwise, the date of `then` in UTC as `YYYY-MM-DD`.
