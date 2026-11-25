# pydantic 13460 — ValidateAs does not serialise with the target type

Issue 13460 in pydantic/pydantic (https://github.com/pydantic/pydantic/issues/13460), fixed by merged
PR #13487.

`ValidateAs` validates a custom type *from* a natively supported type (`from_type`), then calls the
`instantiation_hook` to build the custom object. The broken implementation returns only the validating
`no_info_after_validator_function` schema, so serialisation falls back to the type being validated from:
a field `Annotated[int, ValidateAs(list[int], first_even)]` would dump the list rather than the int, and a
custom object would be returned from `dump_python` untouched. The fix asks the handler for the `source`
schema as well and attaches it as the serialisation schema, falling back to `any_schema()` when the source
has no core schema.

Repair the extracted class. The harness above it is not part of the fix.
