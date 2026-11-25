# Exception groups raised from another exception print their cause chain twice

Issue 14828 in pytest-dev/pytest (https://github.com/pytest-dev/pytest/issues/14828), fixed by merged PR
#14829.

`ExceptionInfo.getrepr()` walks an exception's `__cause__`/`__context__` chain and prints each link. An
`ExceptionGroup` is also rendered by Python's own `format_exception`, which prints the group's cause as well,
so the chain was rendered twice: once by the group and once by pytest's walk. The same happened to a group
raised during handling (the implicit context) and to a nested group. The fix stops pytest's walk at the group,
so every cause and every member appears exactly once.

Repair the extracted package. The whole `src/_pytest` tree is copied verbatim at each revision.
