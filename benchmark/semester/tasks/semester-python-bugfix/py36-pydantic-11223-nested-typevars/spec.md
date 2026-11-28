# Type variables wrongly replaced when two models share the same type variable instance

Issue 11223 in pydantic/pydantic (https://github.com/pydantic/pydantic/issues/11223), fixed by merged PR
#14054.

`rebuild_model_fields` recreates each incomplete field's annotation from the one stored when the class was
created. For a parametrized generic model that stored annotation mixes names from the *origin* class with
forward type arguments, and the two resolve in different namespaces: in `class Model[T](BaseModel): x:
'Later[T]'` a nested, non-generic model must not have its `T` substituted from the enclosing model's
type-variables map. The fix evaluates the origin's own annotation in the origin's namespace before
rebuilding.

Concretely, in `rebuild_model_fields` (`pydantic/_internal/_fields.py`), when `cls` has a parametrized
generic origin, evaluate the origin field's stored annotation inside `ns_resolver.push(origin)` before
calling `_recreate_field_info`; pass the evaluated annotation into `_recreate_field_info` so it evaluates
it with the parametrization's namespace and applies the `typevars_map`.

Repair the extracted package. The whole `pydantic/` tree is copied verbatim at each revision and runs against
the `pydantic-core` version the pinned revision declares (`2.50.0`).
