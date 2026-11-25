# pytest 6750 — fixture arguments of a bound method

Reproduce and fix: a custom collector passes an already-bound method to
`getfuncargnames` with its class. The function must return that method's fixture
arguments, not drop the first argument a second time.

Acceptance: the bound instance method, classmethod and staticmethod all keep
`value`, an unbound function keeps `self`, and the upstream
`test_getfuncargnames_methods` cases still pass.
