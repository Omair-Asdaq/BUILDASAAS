# pytest 14909 — failed monkeypatch mutations and the undo stack

Record an undo entry only after the mutation succeeds. The acceptance makes `__setitem__`,
`__delitem__` and `__delattr__` raise, then requires the corresponding undo stack to stay
empty; it also checks that a successful set/delete sequence still restores the original
value.
