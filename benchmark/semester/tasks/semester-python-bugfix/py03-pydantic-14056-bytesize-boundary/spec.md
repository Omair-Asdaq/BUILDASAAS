# ByteSize.human_readable() shows 1024.0KiB instead of 1.0MiB just below a unit boundary

Issue 14056 in pydantic/pydantic (https://github.com/pydantic/pydantic/issues/14056), fixed by merged PR #14176.

`ByteSize.human_readable()` shows `1024.0KiB` for 1048575 bytes instead of `1.0MiB`: the unit choice compares the unrounded value against the divisor.

Repair the extracted module: Choose the unit from the rounded displayed value, so a value just below a boundary rounds up.

The extracted code is upstream at the broken revision; the labelled stubs are not part of the fix.
