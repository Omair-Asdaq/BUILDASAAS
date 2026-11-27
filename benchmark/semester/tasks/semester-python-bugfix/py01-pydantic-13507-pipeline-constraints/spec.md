# Experimental pipeline: every constraint chained after `ge`/`lt`/`le` is dropped from the JSON schema

Issue 13507 in pydantic/pydantic (https://github.com/pydantic/pydantic/issues/13507), fixed by merged PR #13516.

In the experimental pipeline API, a numeric constraint is dropped when the schema type and the constraint value differ in Python type (for example `validate_as(float).ge(0)` or `Annotated[int, validate_as(int).ge(1).le(100)]` produce a JSON schema with no `minimum`).

Repair the extracted module: Apply the constraint to the numeric core schema without type-casting it, and keep the function-check fallback for non-numeric schemas.

Apply that rule to **every** numeric constraint branch in `_apply_constraint`: `Gt`, `Ge`, `Lt`, `Le` and
`MultipleOf`. Each must set its key on the copied numeric core schema without narrowing on the Python
type of the bound value, and each must keep the function-check fallback for a non-numeric schema.

The extracted code is upstream at the broken revision; the labelled stubs are not part of the fix.
