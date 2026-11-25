# pytest 13564 — a fixture hidden behind another decorator is silently undiscoverable

Issue 13564 in pytest-dev/pytest (https://github.com/pytest-dev/pytest/issues/13564), fixed by merged PR
#13745.

When `@pytest.fixture` ends up *under* another decorator — `@classmethod` above it, or a custom decorator
written with `functools.wraps` — the fixture is not discovered, and the collector said nothing at all: the
fixture simply went missing. The fix walks the object's `__wrapped__` chain looking for a
`FixtureFunctionDefinition` and warns, naming the order to use instead
(`place @pytest.fixture above @classmethod`, and so on).

Repair the extracted code. The shim above it supplies the four helpers pytest itself uses — including the
warning sink the test observes — and does not stand in for the answer.
