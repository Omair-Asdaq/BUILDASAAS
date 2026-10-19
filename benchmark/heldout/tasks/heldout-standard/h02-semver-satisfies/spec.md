# Version ranges

The snapshot is a TypeScript package (`"type": "module"`). Create `src/semver.ts` and export:

    export interface Version { major: number; minor: number; patch: number }
    export function parseVersion(text: string): Version | null
    export function satisfies(version: string, range: string): boolean

The rules the acceptance suite checks, exactly:

1. A version is `MAJOR.MINOR.PATCH`: three non-negative integers without leading zeros (`0` itself is
   allowed), separated by dots, nothing else — no `v` prefix, no prerelease or build tag, no spaces.
   `parseVersion` returns `null` for anything else, and `satisfies` is then `false`.
2. A range is one or more comparators separated by spaces; leading and trailing spaces are ignored, and every
   comparator must hold. A comparator is an operator written directly before a full version: `=`, `>`, `>=`,
   `<`, `<=`, `^`, `~`, or no operator (the same as `=`). The comparator `*` alone matches any version.
3. `^X` means at least `X` and below the next breaking version: `(X.major + 1).0.0` when `X.major > 0`;
   `0.(X.minor + 1).0` when the major is 0 and the minor is not; `0.0.(X.patch + 1)` when both are 0.
4. `~X` means at least `X` and below `X.major.(X.minor + 1).0`.
5. Versions compare by major, then minor, then patch.
6. A range that cannot be read — empty, an unknown operator, a comparator whose version is not a full version —
   makes `satisfies` return `false`. Neither function throws.
