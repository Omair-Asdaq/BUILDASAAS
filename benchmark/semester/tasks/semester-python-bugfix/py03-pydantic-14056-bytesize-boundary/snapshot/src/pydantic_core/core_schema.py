"""A labelled stub of the core-schema builders used by the extracted module."""
from typing import Any, Callable

CoreSchema = dict[str, Any]

def any_schema() -> CoreSchema:
    return {'type': 'any'}

def no_info_plain_validator_function(function: Callable[[Any], Any]) -> CoreSchema:
    return {'type': 'function-plain', 'function': function}

def no_info_after_validator_function(function: Callable[[Any], Any], schema: CoreSchema) -> CoreSchema:
    return {'type': 'function-after', 'function': function, 'schema': schema}

def union_schema(choices: list[CoreSchema]) -> CoreSchema:
    return {'type': 'union', 'choices': choices}

def chain_schema(steps: list[CoreSchema]) -> CoreSchema:
    return {'type': 'chain', 'steps': steps}
