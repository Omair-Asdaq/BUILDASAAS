# pydantic 13631 — a `bool` discriminator's mapping keys

Issue 13631 in pydantic/pydantic (https://github.com/pydantic/pydantic/issues/13631), fixed by merged
PR #13632.

A tagged union discriminated by a `bool` produced mapping keys `"True"`/`"False"` because the key was
formatted with `str(k)`. A serialized payload carries the JSON booleans `true`/`false`, so a schema
consumer matched neither choice. The extracted `GenerateJsonSchema.tagged_union_schema` is upstream at
the broken revision; the acceptance builds schemas directly so the rest of pydantic is not needed.
