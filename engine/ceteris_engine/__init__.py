"""Ceteris's statistics engine: protocol.respond is the entry point; the other modules are pure functions."""

from typing import Any


class EngineError(Exception):
    """A failure the app explains to the user: a kind from @ceteris/contracts' engineError and a plain-English message.

    fields: the extra fields that kind carries, such as terms for "collinear".
    """

    def __init__(self, kind: str, message: str, **fields: Any) -> None:
        super().__init__(message)
        self.kind = kind
        self.message = message
        self.fields = fields

    def body(self) -> dict[str, Any]:
        return {"kind": self.kind, "message": self.message, **self.fields}
