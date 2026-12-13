"""Xiangqi FEN parsing and validation (pure functions, standard library only)."""

from __future__ import annotations

import re
from dataclasses import dataclass

START_FEN = "rnbakabnr/9/1c5c1/p1p1p1p1p/9/9/P1P1P1P1P/1C5C1/9/RNBAKABNR w - - 0 1"

PIECES = frozenset("rnbakcpRNBAKCP")
_EMPTY = frozenset("123456789")
_DIGITS = re.compile(r"[0-9]+\Z")
MAX_FEN_LENGTH = 256


@dataclass(frozen=True)
class Fen:
    """A validated xiangqi position; ``rows`` is canonical run-length encoded."""

    rows: tuple[str, ...]
    side_to_move: str
    halfmove: int
    fullmove: int

    @property
    def fen(self) -> str:
        return f"{'/'.join(self.rows)} {self.side_to_move} - - {self.halfmove} {self.fullmove}"


def _normalize_row(row: str, index: int) -> str:
    squares: list[str] = []
    empty = 0
    columns = 0
    for char in row:
        if char in _EMPTY:
            empty += int(char)
            columns += int(char)
            if columns > 9:
                raise ValueError(f"fen row {index + 1} has more than 9 squares")
        elif char in PIECES:
            if empty:
                squares.append(str(empty))
                empty = 0
            squares.append(char)
            columns += 1
        else:
            raise ValueError(f"fen row {index + 1} has invalid character {char!r}")
    if empty:
        squares.append(str(empty))
    if columns != 9:
        raise ValueError(f"fen row {index + 1} must have exactly 9 squares")
    return "".join(squares)


def _count(field: str, name: str) -> int:
    if not _DIGITS.fullmatch(field):
        raise ValueError(f"fen {name} must be a non-negative integer")
    return int(field)


def parse_fen(value: object) -> Fen:
    """Validate an xiangqi FEN string and return its canonical form."""
    if not isinstance(value, str):
        raise ValueError("fen must be a string")  # noqa: TRY004 - spec requires ValueError
    text = value.strip()
    if not text:
        raise ValueError("fen must not be empty")
    if len(text) > MAX_FEN_LENGTH:
        raise ValueError("fen is too long")
    fields = text.split()
    if len(fields) != 6:
        raise ValueError("fen must have exactly 6 fields")
    rows = fields[0].split("/")
    if len(rows) != 10:
        raise ValueError("fen board must have exactly 10 rows")
    normalized = tuple(_normalize_row(row, index) for index, row in enumerate(rows))
    board = "".join(normalized)
    if board.count("K") != 1 or board.count("k") != 1:
        raise ValueError("fen must contain exactly one K and one k")
    side = fields[1]
    if side not in {"w", "b"}:
        raise ValueError("fen side to move must be w or b")
    if fields[2] != "-":
        raise ValueError('fen third field must be "-"')
    if fields[3] != "-":
        raise ValueError('fen fourth field must be "-"')
    halfmove = _count(fields[4], "halfmove")
    fullmove = _count(fields[5], "fullmove")
    if fullmove < 1:
        raise ValueError("fen fullmove must be at least 1")
    return Fen(rows=normalized, side_to_move=side, halfmove=halfmove, fullmove=fullmove)


def validate_fen(value: object) -> str:
    """Return the canonical FEN string, raising ``ValueError`` when invalid."""
    return parse_fen(value).fen
