"""A labelled stub for pydantic.errors."""
PydanticErrorCodes = str

class PydanticUserError(Exception):
    def __init__(self, message: str, *, code: object = None) -> None:
        super().__init__(message)
        self.code = code
