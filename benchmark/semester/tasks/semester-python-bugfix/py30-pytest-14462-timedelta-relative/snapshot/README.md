# rel parameter treated as absolute tolerance despite its name

This snapshot is a verbatim extraction of `ApproxBase` and `ApproxTimedelta` from `src/_pytest/python_api.py`
at the verified broken revision. The shim above them imports `builtins`, which upstream does for the same
reason; it is not the code under test.

- Issue: https://github.com/pytest-dev/pytest/issues/14462
- Broken revision: `fbab7c5dfe63a22f545207e8dc163ed61ad51d98`
- Fixed revision: `2c555d62fa2c51ccb0c4c1cdd6243149ce4ffa97`
- Licence: MIT (see LICENSE.upstream)
