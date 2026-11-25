"""A minimal reproduction: a default list argument is shared across calls."""

def add_tag(tag, tags=[]):
    tags.append(tag)
    return tags
