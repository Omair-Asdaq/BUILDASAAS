# Experimental pipeline: every constraint chained after `ge`/`lt`/`le` is dropped from the JSON schema

This snapshot is a verbatim extraction of the upstream file at the verified broken revision.
- Issue: https://github.com/pydantic/pydantic/issues/13507
- Broken revision: `d0ffa0951e47fd7349032e4b2ea9a54dc28fd435`
- Fixed revision: `60d4c4873e44d587c8d70d7a1c731f7361fe55eb`
- Licence: MIT (see LICENSE.upstream)

The modules named `annotated_types`, `pydantic_core` and `pydantic` are labelled stubs, only so the
extracted module can import. They are not the code under test.
