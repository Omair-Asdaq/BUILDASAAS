"""The corrected implementation."""

def is_before(left, right):
    from datetime import datetime
    return datetime.fromisoformat(left) < datetime.fromisoformat(right)
