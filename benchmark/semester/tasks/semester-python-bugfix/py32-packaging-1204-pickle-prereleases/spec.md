# packaging 1204 — Requirement pickle drops specifier prereleases

Issue 1204 in pypa/packaging (https://github.com/pypa/packaging/issues/1204), fixed by merged PR #1206.

`Requirement` promises a stable pickle format. Its `__getstate__` returned only the requirement string —
compact and stable, but a `SpecifierSet`'s explicit `prereleases` override is not expressible in that string,
so `r.specifier.prereleases = True` came back as `None` after a round trip and the requirement silently
changed meaning. The fix stores `(string, prereleases)` and restores it on load, while continuing to accept
both older formats: the plain `__dict__` written by packaging <= 26.1 and the string-only form of 26.2.

Repair the extracted package. The whole `src/packaging` tree is copied verbatim at each revision.
