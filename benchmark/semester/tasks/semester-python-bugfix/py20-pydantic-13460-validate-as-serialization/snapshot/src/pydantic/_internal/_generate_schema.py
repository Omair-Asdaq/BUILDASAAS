"""A labelled stub for ``pydantic._internal._generate_schema``.

Only so the extracted ``ValidateAs`` can perform its lazy import of ``GENERATE_SCHEMA_ERRORS``; this
module is not the code under test.
"""


class _GENERATE_SCHEMA_ERRORS(Exception):
    pass


GENERATE_SCHEMA_ERRORS = (_GENERATE_SCHEMA_ERRORS,)
