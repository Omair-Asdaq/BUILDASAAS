# pydantic 14064 — `typing.Self` in a parametrized generic dataclass

Issue 14064 in pydantic/pydantic (https://github.com/pydantic/pydantic/issues/14064), fixed by merged PR
#14065.

`GenerateSchema._generate_schema_inner` resolves a `typing.Self` annotation to the enclosing type and then
falls through to the origin dispatch. For a *parametrized generic* dataclass the resolved value is a generic
alias (`SelfRef[int]`), not the bare class, so the `origin` the caller computed from `typing.Self` is stale:
the method dispatched on the wrong form and the recursive field ended up as an unknown schema instead of
referring back to the model. The fix recomputes the origin from the resolved object.

Repair the extracted method. The rest of the class is a labelled harness; `typing_objects` mirrors the two
predicates this method calls and does not stand in for the answer.
