# packaging 1500 — Requirement() rejects valid PEP 508 strings with a === specifier

Issue 1500 in pypa/packaging (https://github.com/pypa/packaging/issues/1500), fixed by merged PR #1531.

`===` is the arbitrary-equality operator and its version may contain characters a normal specifier cannot,
including commas. `_try_parse_specifier_set` used to refuse any `SPECIFIER_LIST` token containing `===`, so
the parser fell back to splitting the list into individual specifiers, and a valid string such as
`foo===arbitrarystring,>=1` was rejected. The fast path no longer special-cases `===`: `SpecifierSet`
parses the token correctly, and the fallback still handles genuinely invalid text.

Repair the extracted module.
