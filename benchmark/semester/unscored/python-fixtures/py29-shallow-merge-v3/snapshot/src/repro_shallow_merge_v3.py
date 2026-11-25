"""A minimal reproduction: a configuration merge drops nested keys."""

def merge(base, override):
    return {**base, **override}
