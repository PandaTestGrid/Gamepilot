"""Exact, bounded verification memo owned by one synchronous feed scope."""

from __future__ import annotations

from collections.abc import Callable, Iterator
from contextlib import contextmanager
from contextvars import ContextVar
from dataclasses import dataclass, field
from functools import wraps

import numpy as np

_MAX_ENTRIES = 16
_MAX_BYTES = 8 * 1024 * 1024


@dataclass
class _Memo:
    entries: dict[tuple, object] = field(default_factory=dict)
    byte_count: int = 0


_ACTIVE: ContextVar[_Memo | None] = ContextVar('overlap_verification_memo', default=None)


def _pixels(array: np.ndarray) -> tuple[tuple, int]:
    content = np.ascontiguousarray(array).tobytes()
    return (array.shape, array.dtype.str, content), len(content)


def _option(value: object) -> tuple | None:
    # Deliberately avoid custom equality/hash or array-valued options. Distinguish
    # bool/int/float even when Python considers their values equal.
    if value is None or type(value) in (bool, int, float, str, bytes):
        return type(value), value
    if type(value) is tuple:
        items = tuple(_option(item) for item in value)
        if all(item is not None for item in items):
            return tuple, items
    return None


@contextmanager
def overlap_verification_scope() -> Iterator[None]:
    """Create an isolated memo; restore outer scope even on exception/cancellation.

    No memo is retained across feeds. Each thread/context entering this manager
    owns its own dictionary. Nested scopes do not inherit an outer scope's hits.
    """
    token = _ACTIVE.set(_Memo())
    try:
        yield
    finally:
        _ACTIVE.reset(token)


def verification_scope[**P, R](function: Callable[P, R]) -> Callable[P, R]:
    """Give each invocation its own memo without changing the callable's API."""
    @wraps(function)
    def wrapped(*args: P.args, **kwargs: P.kwargs) -> R:
        with overlap_verification_scope():
            return function(*args, **kwargs)

    return wrapped


def memoized_overlap[**P, R](function: Callable[P, R]) -> Callable[P, R]:
    """Memoize exact old/seen/new pixels and explicit options inside a scope.

    Full byte strings, not digests or mutable array identities, are retained in
    keys. Capacity refusal simply computes normally; no acceptance rule changes.
    ``None`` is a cacheable result. The wrapped callable remains patchable.
    """
    @wraps(function)
    def wrapped(*args: P.args, **kwargs: P.kwargs) -> R:
        memo = _ACTIVE.get()
        if memo is None or len(args) < 3 or not all(isinstance(a, np.ndarray) for a in args[:3]):
            return function(*args, **kwargs)
        # Refuse before copying pixels when the candidate cannot fit the budget.
        if any(a.dtype.hasobject for a in args[:3]):
            return function(*args, **kwargs)
        size = sum(a.nbytes for a in args[:3])
        if size > _MAX_BYTES:
            return function(*args, **kwargs)
        options = _option((args[3:], tuple(sorted(kwargs.items()))))
        if options is None:
            return function(*args, **kwargs)
        # Explicit option strings/bytes are retained too; count them toward the
        # same hard payload limit instead of allowing a huge keyword to escape it.
        def option_bytes(value: object) -> int:
            if isinstance(value, bytes):
                return len(value)
            if isinstance(value, str):
                return len(value.encode('utf-8'))
            if isinstance(value, tuple):
                return sum(option_bytes(item) for item in value)
            return 0

        size += option_bytes(options)
        if size > _MAX_BYTES:
            return function(*args, **kwargs)
        pixels = tuple(_pixels(array)[0] for array in args[:3])
        key = (function, pixels, options)
        if key in memo.entries:
            return memo.entries[key]  # type: ignore[return-value]
        result = function(*args, **kwargs)
        # Recursive calls may have filled capacity while computing this result.
        if len(memo.entries) < _MAX_ENTRIES and memo.byte_count + size <= _MAX_BYTES:
            memo.entries[key] = result
            memo.byte_count += size
        return result

    return wrapped
