# pkgsolve

The core of a package manager.

## Versions and ranges

`src/semver` follows npm: versions are `MAJOR.MINOR.PATCH` with an optional prerelease (`-beta.1`) and
build (`+sha.5`). Ranges are comparators (`>=1.2.0 <2`), X-ranges (`1.x`, `*`), carets (`^1.2.3`), tildes
(`~1.2.3`), hyphens (`1.2.3 - 2.0.0`) and `||` between them. A prerelease version satisfies a range only
when the range itself names a prerelease of the same `MAJOR.MINOR.PATCH`.

## Resolution

`resolve(manifest, registry)` walks the requirements breadth first from the root (dependencies in the
order they are declared). The first time a package is required, the newest version the requirement allows
is chosen (or its locked version, if a lockfile is given and the lock still satisfies the requirement).
Yanked versions are never chosen. Every later requirement on that package must be satisfied by that
version, or resolution fails. Optional dependencies that cannot be found are skipped; peer dependencies
are checked at the end and only warned about.

## After resolution

The lockfile records what was chosen; the install order puts dependencies before dependents; the layout
hoists packages to the top of `node_modules` where it can; `why` shows the paths from the root to a package.
