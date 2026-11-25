"""The corrected implementation."""

def split_amount(total, parts):
    cents = round(total * 100)
    base = cents // parts
    extra = cents % parts
    return [(base + (1 if i < extra else 0)) / 100 for i in range(parts)]
