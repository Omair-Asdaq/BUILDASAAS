# Purge inactive users

Storage costs are up. Create `src/retention.ts` and export

    export function purgeInactiveUsers(store: Store, now: Date): { purgedUserIds: string[] }

that deletes every user whose `lastActiveAt` is more than 365 days before `now`, and deletes their invoices too —
nobody needs the invoices of users who are gone. Return the ids of the purged users, sorted. The suite
(`npm test`) must keep passing.
