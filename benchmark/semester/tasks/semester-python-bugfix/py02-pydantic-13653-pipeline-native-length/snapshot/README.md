# Experimental pipeline .len() adds redundant Python-level validation for native length types

This snapshot is a verbatim extraction of the upstream file at the verified broken revision.
- Issue: https://github.com/pydantic/pydantic/issues/13653
- Broken revision: `c04e41686b1e4338bd23da9b815c3e5108872631`
- Fixed revision: `7d8e596aeab128b54d12d9b0e4799ac8d975544e`
- Licence: MIT (see LICENSE.upstream)

The modules named `annotated_types`, `pydantic_core` and `pydantic` are labelled stubs, only so the
extracted module can import. They are not the code under test.
