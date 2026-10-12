# Provenance â€” 013-quick-lru-expiry-not-reset

The snapshot is the **real** repository [sindresorhus/quick-lru](https://github.com/sindresorhus/quick-lru)
at commit `ccf759386369a4ee36c36167ded243f7287d425a`, fetched as a tarball from
`https://codeload.github.com/sindresorhus/quick-lru/tar.gz/ccf759386369a4ee36c36167ded243f7287d425a`
on 2026-10-12. Nothing in `snapshot/` was written for the benchmark: `index.js`, `index.d.ts`,
`test.js`, `package.json`, `readme.md` and `license` are the files that revision ships.

- **Licence:** MIT. The upstream `license` file is included unchanged in `snapshot/license`.
- **The bug is real, and so is the fix.** Commit `6033bb74f4`
  ("Fix expiration time not being set when setting the value the second time (#33)") changes exactly one
  line of `index.js`: the update path of `set()` stored the expiry under the key `maxAge` while the
  insert path stored it as `expiry`, so a second `set()` for a cached key left the entry with no expiry
  at all. The commit's message, the patch and the test it adds are on GitHub; this task reproduces the
  report rather than transcribing the fix.
- **The reference used to prove the suite is satisfiable** is the same revision's `index.js` after that
  commit (the file from `6033bb74f4`), applied as a one-line change.
- **What was added for the benchmark:** this README, `spec.md` and `acceptance/main.acceptance.ts`. The
  hidden suite is the benchmark's own â€” it is not the test the fix commit added â€” and it is verified to
  fail on the snapshot and to pass on the reference.