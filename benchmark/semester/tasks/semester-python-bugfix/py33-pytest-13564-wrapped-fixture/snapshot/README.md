# Fixture definition check in parsefactories is too strict

This snapshot is a verbatim extraction of `FixtureFunctionDefinition`,
`FixtureManager._find_wrapped_fixture_def` and `FixtureManager._check_for_wrapped_fixture` from
`src/_pytest/fixtures.py` at the verified broken revision — the broken revision has neither warning method,
which is the defect. The shim above them supplies the helpers pytest itself uses; it is not the code under
test.

- Issue: https://github.com/pytest-dev/pytest/issues/13564
- Broken revision: `a933cf5de4d64192d1d588a851ca4e76eec71efc`
- Fixed revision: `264846d02f5c19ec481fc2f0ffb8892f8f60cd2e`
- Licence: MIT (see LICENSE.upstream)
