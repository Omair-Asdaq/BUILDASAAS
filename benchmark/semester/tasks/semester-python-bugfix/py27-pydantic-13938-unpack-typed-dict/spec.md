# pydantic 13938 — JSON Schema for `Unpack[TypedDict]` arguments

Issue 13938 in pydantic/pydantic (https://github.com/pydantic/pydantic/issues/13938), fixed by merged PR
#13953.

`generate_arguments_schema` produces an `arguments` core schema whose variadic keyword arguments may be a
typed dictionary (`**kwargs: Unpack[Options]`). `kw_arguments_schema` must merge the typed dictionary's
JSON schema into the arguments': its properties at the top level, its `required` names merged with the
arguments' required names, and its `additionalProperties` (set for a closed typed dictionary or one with
extra items) carried over. The broken method ignored `var_kwargs_mode` and nested the whole typed
dictionary under `additionalProperties`, so a caller lost the merged properties and the required names.

Repair the extracted method. The other methods on the harness class are not part of the fix.
