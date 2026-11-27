# pytest 13885 — a skipped unittest class still ran its autouse fixtures

Issue 13885 in pytest-dev/pytest (https://github.com/pytest-dev/pytest/issues/13885), fixed by merged PR
#14210.

For a `unittest.TestCase` subclass decorated with `@unittest.skip` / `@unittest.skipIf`, `UnitTestCase`
skipped registering the setup-class fixtures but did nothing to stop the class's other autouse fixtures from
running, so a class-scoped autouse fixture could execute even though every test in the class was skipped.
The fix registers an autouse class-scoped fixture that raises `skip.Exception` with the class's own reason,
which makes the skip happen as a fixture instead of as a collection-time special case.

Repair the extracted method. The rest of the class is a labelled harness: it records registrations and
supplies the two pytest names the method uses, and it does not stand in for the answer.

The method is `_register_unittest_skip_fixture(cls)`, taking the decorated class. It registers exactly
one autouse, class-scoped fixture named `_unittest_skip_fixture_<cls.__qualname__>` on the instance's
`nodeid`; the fixture is callable with a `FixtureRequest` and raises
`skip.Exception(cls.__unittest_skip_why__, _use_item_location=True)`.
