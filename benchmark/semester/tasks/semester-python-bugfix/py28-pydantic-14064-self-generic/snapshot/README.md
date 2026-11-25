# `typing.Self` in a parametrized generic dataclass now fails schema generation

This snapshot is a verbatim extraction of `GenerateSchema._generate_schema_inner` from
`pydantic/_internal/_generate_schema.py` at the verified broken revision. The rest of the class is a labelled
harness for the collaborators the method calls; it is not the code under test.

- Issue: https://github.com/pydantic/pydantic/issues/14064
- Broken revision: `26693b2a9bc361deed440a2b317895f35620eb01`
- Fixed revision: `27f3c351f9c62b22a11c6e6e7dc1a14921467dab`
- Licence: MIT (see LICENSE.upstream)
