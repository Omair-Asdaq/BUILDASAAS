"""A minimal reproduction: a slug keeps accents and punctuation."""

def slugify(text):
    return text.lower().replace(' ', '-')
