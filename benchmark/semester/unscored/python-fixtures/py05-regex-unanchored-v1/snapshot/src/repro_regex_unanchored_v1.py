"""A minimal reproduction: a code validator matches a prefix instead of the whole value."""

def is_valid_code(code):
    import re
    return re.match(r'[A-Z]{2}[0-9]{3}', code) is not None
