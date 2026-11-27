# Experimental pipeline .len() adds redundant Python-level validation for native length types

Issue 13653 in pydantic/pydantic (https://github.com/pydantic/pydantic/issues/13653), fixed by merged PR #13659.

In the experimental pipeline API, `.len()` and the ordering constraints on native length/ordering schema types add an extra Python-level check instead of setting the core schema constraint.

Repair the extracted module: Apply native length/ordering constraints directly on the core-schema types that support them, and keep the function-check fallback for everything else.

The ordering constraints (`Gt`, `Ge`, `Lt`, `Le`) are native on the core-schema types `int`, `float`,
`decimal`, `fraction`, `date`, `time`, `datetime` and `timedelta`. `Len` is native on `str`, `bytes`,
`list`, `tuple`, `set`, `frozenset`, `dict` and `generator`. Every other schema type keeps the
function-check fallback.

The extracted code is upstream at the broken revision; the labelled stubs are not part of the fix.
