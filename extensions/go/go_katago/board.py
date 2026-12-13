"""Go board parsing and GTP coordinate conversion (pure, no engine).

Board rows are strings of ``.`` (empty), ``x`` (black) and ``o`` (white); row 0 is the top
and column 0 the left. GTP columns are the letters A..T without I, rows count from the
bottom, so ``D4`` on a 19-line board is ``x=3, y=15``.
"""

from __future__ import annotations

from typing import Any

SIZES = (9, 13, 19)
COLUMNS = "ABCDEFGHJKLMNOPQRST"
PASS = "pass"
SIDES = {"black": "B", "white": "W"}
STONES = {"x": "B", "o": "W"}
_BOARD_ERROR = "board must be 9, 13 or 19 lines square"

Point = tuple[int, int]


def parse_board(value: Any) -> tuple[str, ...]:
    """Validate the board and return it as a tuple of row strings."""
    if not isinstance(value, list) or len(value) not in SIZES:
        raise ValueError(_BOARD_ERROR)
    size = len(value)
    rows: list[str] = []
    for row in value:
        if not isinstance(row, str) or len(row) != size:
            raise ValueError(_BOARD_ERROR)
        rows.append(row)
    if any(char not in ".xo" for row in rows for char in row):
        raise ValueError("board may only contain '.', 'x' and 'o'")
    return tuple(rows)


def parse_side(value: Any) -> str:
    if not isinstance(value, str) or value not in SIDES:
        raise ValueError("invalid side")
    return value


def point_to_gtp(x: int, y: int, size: int) -> str:
    """``(0, 0)`` on 19 lines -> ``A19``; ``(3, 15)`` -> ``D4``."""
    if size not in SIZES or not (0 <= x < size and 0 <= y < size):
        raise ValueError("point outside the board")
    return f"{COLUMNS[x]}{size - y}"


def gtp_to_point(text: Any, size: int) -> Point | str:
    """Parse a GTP vertex into ``(x, y)``, or ``"pass"``; raise ``ValueError`` when malformed."""
    if not isinstance(text, str):
        raise ValueError("move must be a string")  # noqa: TRY004 - callers treat every bad vertex alike
    token = text.strip().upper()
    if token == "PASS":
        return PASS
    if len(token) < 2 or token[0] not in COLUMNS or not token[1:].isdecimal():
        raise ValueError(f"invalid move: {text!r}")
    x = COLUMNS.index(token[0])
    number = int(token[1:])
    if not (x < size and 1 <= number <= size):
        raise ValueError(f"move outside the board: {text!r}")
    return (x, size - number)


def initial_stones(board: tuple[str, ...]) -> list[list[str]]:
    """KataGo ``initialStones`` (``[["B", "D4"], ...]``) for every stone on the board."""
    size = len(board)
    return [
        [STONES[char], point_to_gtp(x, y, size)]
        for y, row in enumerate(board)
        for x, char in enumerate(row)
        if char != "."
    ]


def point_json(move: Point | str) -> dict[str, int] | str:
    """Contract encoding of a move: ``{"x", "y"}`` or ``"pass"``."""
    if move == PASS:
        return PASS
    assert isinstance(move, tuple)
    return {"x": move[0], "y": move[1]}
