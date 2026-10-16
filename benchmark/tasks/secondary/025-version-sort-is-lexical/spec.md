# 1.10.0 is listed as older than 1.9.0

`snapshot/` is a small release-tag library: `src/version.ts` parses and compares versions,
`src/releases.ts` sorts tags and finds the latest stable one, `src/version.test.ts` is its existing
suite, and `README.md` documents the API.

The report:

> After we tagged `1.10.0`, `latestStable` still answers `1.9.0`, and the release list puts
> `2.0.0-rc.10` below `2.0.0-rc.9`.

What must hold after your change (this is Semantic Versioning 2.0.0 precedence):

1. `major`, `minor` and `patch` compare **numerically**, in that order.
2. A version with a pre-release is older than the same `major.minor.patch` without one.
3. Two pre-releases compare identifier by identifier: identifiers of digits only compare numerically; a
   numeric identifier is older than an alphanumeric one; alphanumeric identifiers compare in ASCII
   order; when every shared identifier is equal, the one with fewer identifiers is older. So
   `1.0.0-alpha < 1.0.0-alpha.1 < 1.0.0-alpha.beta < 1.0.0-beta < 1.0.0-beta.2 < 1.0.0-beta.11 <
   1.0.0-rc.1 < 1.0.0`.
4. Build metadata (`+...`) and a leading `v` do not affect the order: `v1.0.0+build.5` equals `1.0.0`.
5. `compareVersions(a, b)` is negative when `a` is older, positive when newer, 0 when equal — only the
   sign is part of the contract.
6. `sortReleases` (newest first, invalid tags skipped) and `latestStable` follow these rules.
   `parseVersion` is unchanged. Keep the public API, and the existing suite keeps passing.

The hidden acceptance suite is applied after your change. A fix that special-cases its inputs will not
pass it. State which line you changed and why.
