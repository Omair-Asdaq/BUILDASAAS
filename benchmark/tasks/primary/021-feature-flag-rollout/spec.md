# Feature flag rollout

The snapshot is a TypeScript package (`"type": "module"`). Create `src/flags.ts` and export:

    export interface Flag {
      key: string;
      percentage: number;          // 0..100, an integer
      allow: readonly string[];    // user ids that always get the feature
      deny: readonly string[];     // user ids that never get it
    }

    export function bucketOf(key: string, userId: string): number
    export function isEnabled(flag: Flag, userId: string): boolean

The rules:

1. `bucketOf` is the 32-bit FNV-1a hash of the string `` `${key}:${userId}` `` modulo 100. FNV-1a here:
   start from `2166136261`; for each UTF-16 code unit `c` of the string, `hash = hash ^ c`, then
   `hash = Math.imul(hash, 16777619)`; the result is `hash >>> 0`.
2. `percentage` must be an integer from 0 to 100, or `isEnabled` throws a `RangeError` whose message
   names `percentage`.
3. A user in `deny` is never enabled — even when also in `allow`. Otherwise a user in `allow` is always
   enabled. Otherwise the user is enabled exactly when `bucketOf(flag.key, userId) < flag.percentage`.
