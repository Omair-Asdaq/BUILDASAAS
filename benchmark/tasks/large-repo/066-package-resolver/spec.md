# The resolver gives up when the first version it picks does not work out

`snapshot/` is `pkgsolve`, the core of a package manager: semver versions and ranges (npm's rules, prereleases
included), a registry with dist-tags, yanked and deprecated versions, manifests, a resolver, lockfiles, an
install order and a hoisted `node_modules` layout, audit, outdated, `why`, licenses, workspaces and a small
CLI. It has its own suite (`npm test`), and its README describes resolution.

The resolver is greedy: the first range it meets for a package fixes the version (the newest that range
allows), and a later range that version does not satisfy is an error, even when other versions would satisfy
everyone. Resolution must search.

What must hold after your change (`resolve(manifest, registry, options)`; the root's requirements are its
`dependencies`, its `optionalDependencies`, and with `includeDev` its `devDependencies`):

1. **A solution.** The result holds exactly one version of each package that is required: by the root, or
   by a chosen version's `dependencies` (and `optionalDependencies`, see 6). Every requirement on a package
   (from the root or from any chosen version) is satisfied by its chosen version. Nothing unrequired is in it.
2. **Search.** When the newest version of a package cannot be part of a solution, older ones are tried, for
   that package and for the packages chosen before it, until a solution is found or every possibility has
   been ruled out. The search stays fast when a conflict lies between a few packages: packages chosen in
   between that have nothing to do with it are not retried in every combination of their versions. A graph
   of about a hundred packages with ten versions each, whose only conflict is between two of them, resolves
   in well under a second, and so does one whose conflict cannot be resolved.
3. **Preference.** If one solution has every package at a version at least as new as in any other
   solution, that solution is the result. Versions marked yanked are never chosen, unless (4) locked.
4. **The lockfile.** With `options.lockfile`, a package's locked version is tried before any other version
   of it, so a locked version that can still be part of a solution stays, even when newer versions exist.
   A locked version that cannot is replaced. A locked yanked version may be kept.
5. **Overrides.** The root manifest's `overrides` (package name to range) replace the range of every
   requirement on that package, the root's own included.
6. **Optional dependencies.** An optional dependency (the root's, or a chosen version's) is in the result
   when it can be; when no version of it can be part of a solution (or the package does not exist), it is
   left out, listed in `skipped` (sorted, each once), and the rest is resolved without it.
7. **Peer dependencies.** A chosen version's `peerDependencies` constrain the peers when they are in the
   result: the result never holds a peer outside the range. A peer that is not in the result adds a
   `missing_peer` warning (`{ code, package, peer }`) and nothing else.
8. **Failure.** When no solution exists, `resolve` throws a `ResolveError` coded `unsatisfiable`, whose
   `package` is a package the failure is about: one with no version that satisfies every requirement the
   attempts placed on it. A required package that is not in the registry is still `unknown_package`.
9. **Audit fix.** `auditFix(manifest, registry, advisories, lockfile, options?)` (exported from the package
   index; `options` as for `resolve`, without the lockfile) resolves again with every version an advisory
   names treated as unavailable (as if yanked, even when locked), and returns `{ resolution, unfixable }`.
   A vulnerable package is unfixable when no solution avoids all of its vulnerable versions: `unfixable`
   lists those (sorted), their vulnerable versions are allowed again, and every other package avoids its
   vulnerable versions.
10. **Everything downstream.** The lockfile, the install order, the hoisted layout and `why` are built from
    the result of 1 to 7, as before.
11. **The CLI.** `parseArgs(['audit', '--fix'])` gives an audit command with `fix: true` (`fix: false`
    without the flag). `runCommand` runs it as the audit fix (dev dependencies included unless production):
    the result's lockfile records the fixed resolution, the output is the install summary followed by one
    line `unfixable <name>` per unfixable package, and the exit code is 1 when any package is unfixable,
    0 otherwise.

Everything else holds as before: when the greedy choices work out, the result is the same as today, and the
existing suite passes.
