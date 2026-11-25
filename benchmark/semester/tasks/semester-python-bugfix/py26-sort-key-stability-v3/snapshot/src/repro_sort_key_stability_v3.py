"""A minimal reproduction: ranking loses the declared tie-break order."""

def rank(scores):
    return sorted(scores, key=lambda row: row["score"])
