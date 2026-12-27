"""Stable extension runtime/host API error codes."""

from __future__ import annotations

METHOD_NOT_FOUND = -32601
INVALID_PARAMS = -32602
INTERNAL_ERROR = -32603
PERMISSION_DENIED = -32001
NOT_ACTIVE = -32002
TIMEOUT = -32003
CANCELLED = -32004
MESSAGE_TOO_LARGE = -32005
BUSY = -32006
NOT_AVAILABLE = -32007


class ExtensionError(Exception):
    """An extension-facing error with a stable JSON-RPC style code."""

    def __init__(self, code: int, message: str):
        super().__init__(message)
        self.code = code
        self.message = message


def as_error(code: int, message: str) -> ExtensionError:
    return ExtensionError(code, message)
