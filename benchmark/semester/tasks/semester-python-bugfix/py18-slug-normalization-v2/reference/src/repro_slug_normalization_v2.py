"""The corrected implementation."""

def slugify(text):
    import re
    import unicodedata
    normalized = unicodedata.normalize('NFKD', text).encode('ascii', 'ignore').decode()
    return re.sub(r'[^a-z0-9]+', '-', normalized.lower()).strip('-')
