"""The corrected implementation."""

def rank(scores):
    return sorted(scores, key=lambda row: (-row["score"], row["name"]))
