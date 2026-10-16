# release-tags

- `parseVersion('v1.2.3-rc.1+build.5')` gives `{ major: 1, minor: 2, patch: 3, prerelease: ['rc', '1'] }`.
- `compareVersions(a, b)` orders two versions by Semantic Versioning precedence.
- `sortReleases(tags)` lists the valid tags newest first; `latestStable(tags)` is the newest tag without
  a pre-release, or `null`.
