"""A minimal reproduction: an amount split loses the rounding remainder."""

def split_amount(total, parts):
    each = int(total) // parts
    return [each] * parts
