# ValidateAs does not serialise with the target type

This snapshot is a verbatim extraction of `ValidateAs` from `pydantic/functional_validators.py` at the
verified broken revision. The small harness above the class supplies the core-schema builders it calls
and the handler protocol it is typed against; it is not the code under test.

- Issue: https://github.com/pydantic/pydantic/issues/13460
- Broken revision: `f3a41a2c2c81758ce0e96df8788ed95db042946c`
- Fixed revision: `92c882024cc5b6fd13010b6948cdf36c8f159a36`
- Licence: MIT (see LICENSE.upstream)
