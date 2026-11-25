# pytest.warns re-emits warnings with module="warnings"

This snapshot is a verbatim extraction of `WarningsRecorder` and `WarningsChecker` from
`src/_pytest/recwarn.py` at the verified broken revision. The small harness above the classes supplies
the three pytest helpers they call; it is not the code under test.

- Issue: https://github.com/pytest-dev/pytest/issues/11933
- Broken revision: `198eff1604e7b649e3fdcf306306517070d19235`
- Fixed revision: `1c36631c68427619646d9f12904cc513e48d472b`
- Licence: MIT (see LICENSE.upstream)
