# pkgsolve

The core of a package manager.

## Versions and ranges

`src/semver` follows npm: versions are `MAJOR.MINOR.PATCH` with an optional prerelease (`-beta.1`) and
build (`+sha.5`). Ranges are comparators (`>=1.2.0 <2`), X-ranges (`1.x`, `*`), carets (`^1.2.3`), tildes
(`~1.2.3`), hyphens (`1.2.3 - 2.0.0`) and `||` between them. A prerelease version satisfies a range only
when the range itself names a prerelease of the same `MAJOR.MINOR.PATCH`.

## Resolution

`resolve(manifest, registry)` searches for one version per required package that satisfies every
requirement. Packages are decided in the order they are first required (the root's dependencies in the
order they are declared); each one's locked version is tried first, then its versions newest first, and
yanked versions are never chosen unless locked. When a choice leads to a conflict, the search goes back to
the decisions the conflict rests on and tries their older versions. Optional dependencies that cannot fit
are left out (`skipped`); peers that are installed must fit their dependents' ranges, and missing peers are
warned about. When nothing works, a `ResolveError` coded `unsatisfiable` names the package that ran out of
versions. `auditFix` resolves again with the versions advisories name made unavailable.

## After resolution

The lockfile records what was chosen; the install order puts dependencies before dependents; the layout
hoists packages to the top of `node_modules` where it can; `why` shows the paths from the root to a package.
