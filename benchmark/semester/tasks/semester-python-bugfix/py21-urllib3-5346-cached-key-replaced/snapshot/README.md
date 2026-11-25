# PoolManager replaces the cached PoolKey on every request

This snapshot is a verbatim extraction of `RecentlyUsedContainer` from `src/urllib3/_collections.py` at
the verified broken revision. The small harness above the class only re-exports the names the class is
declared against; it is not the code under test.

- Issue: https://github.com/urllib3/urllib3/issues/5346
- Broken revision: `5feb993421a48a508bc70c78e745337cc6415265`
- Fixed revision: `2aa7e9c35234a90a1ce09b84dc7b706a6d604674`
- Licence: BSD-3-Clause (see LICENSE.upstream)
