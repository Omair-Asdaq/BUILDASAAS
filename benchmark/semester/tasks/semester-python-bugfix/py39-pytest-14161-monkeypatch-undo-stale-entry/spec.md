# MonkeyPatch.setattr() leaves a stale undo entry when setattr raises

Issue 14161 in pytest-dev/pytest (https://github.com/pytest-dev/pytest/issues/14161), fixed by merged PR #14209.

When `MonkeyPatch.setattr` is asked to set an attribute that the target refuses (for example an instance whose class declares `__slots__ = ()`), it records the undo entry before the failing `setattr`. The later `undo()` therefore tries to `delattr` a name that was never set and raises `AttributeError` during teardown.

Repair the extracted module: Record the undo entry only after `setattr` has succeeded.

The extracted code is upstream at the broken revision; `reference/` is the merged fix.
