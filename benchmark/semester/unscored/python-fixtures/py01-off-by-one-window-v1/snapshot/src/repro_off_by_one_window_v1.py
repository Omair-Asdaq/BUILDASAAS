"""A minimal reproduction: a pagination window drops its last item."""

def page_slice(items, page, size):
    end = page * size + size - 1
    return items[page * size:end]
