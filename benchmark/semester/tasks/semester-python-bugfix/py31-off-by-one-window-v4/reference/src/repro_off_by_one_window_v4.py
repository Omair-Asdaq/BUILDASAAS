"""The corrected implementation."""

def page_slice(items, page, size):
    end = page * size + size
    return items[page * size:end]
