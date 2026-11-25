"""The corrected implementation."""

def is_valid_code(code):
    import re
    return re.fullmatch(r'[A-Z]{2}[0-9]{3}', code) is not None
