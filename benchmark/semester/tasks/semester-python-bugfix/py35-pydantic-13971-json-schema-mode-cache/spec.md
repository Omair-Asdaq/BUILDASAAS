# pydantic 13971 — a JSON-schema cache key ignores a nested `json_schema_mode_override`

Issue 13971 in pydantic/pydantic (https://github.com/pydantic/pydantic/issues/13971), fixed by merged PR
#13980.

`GenerateJsonSchema` caches a generated schema per core-schema reference. The mode a class asked for through
`ConfigDict(json_schema_mode_override=...)` was pushed onto the config stack *after* the cache lookup, so a
class that generates first in serialization mode and later in validation mode — or the other way round — is
served the first result. The fix pushes the class config before the lookup, so the cache key includes the
mode.

Repair the extracted package. The whole `pydantic/` tree is copied verbatim at each revision and runs
against the `pydantic-core` version the pinned revision declares (`2.50.0`); no shim stands in for the fix.
