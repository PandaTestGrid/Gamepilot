"""15x15 gomoku board validation and coordinate helpers (rows top-down, ``x`` column, ``y`` row)."""

from __future__ import annotations

from typing import Any

SIZE = 15
EMPTY = "."
BLACK = "x"
WHITE = "o"
SIDES = {"black": BLACK, "white": WHITE}
_LETTERS = "ABCDEFGHIJKLMNO"
_DIRECTIONS = ((1, 0), (0, 1), (1, 1), (1, -1))

Coord = tuple[int, int]


def parse_board(value: Any) -> tuple[str, ...]:
    """Validate a 15x15 board of ``.``/``x``/``o`` rows and return it as a tuple."""
    if not isinstance(value, list) or len(value) != SIZE:
        raise ValueError(f"board must be a list of {SIZE} rows")
    rows = []
    for row in value:
        if not isinstance(row, str) or len(row) != SIZE:
            raise ValueError(f"each board row must be a string of {SIZE} characters")
        if set(row) - {EMPTY, BLACK, WHITE}:
            raise ValueError("board may only contain '.', 'x' and 'o'")
        rows.append(row)
    return tuple(rows)


def count_stones(board: tuple[str, ...]) -> tuple[int, int]:
    """Return ``(black, white)`` stone counts."""
    return (
        sum(row.count(BLACK) for row in board),
        sum(row.count(WHITE) for row in board),
    )


def has_five(board: tuple[str, ...], stone: str | None = None) -> bool:
    """True when ``stone`` (or either colour) has five or more in a row."""
    for y in range(SIZE):
        for x in range(SIZE):
            colour = board[y][x]
            if colour == EMPTY or (stone is not None and colour != stone):
                continue
            for dx, dy in _DIRECTIONS:
                if _run_length(board, x, y, dx, dy, colour) >= 5:
                    return True
    return False


def _run_length(
    board: tuple[str, ...], x: int, y: int, dx: int, dy: int, colour: str
) -> int:
    length = 0
    while 0 <= x < SIZE and 0 <= y < SIZE and board[y][x] == colour:
        length += 1
        x += dx
        y += dy
    return length


def makes_five(board: tuple[str, ...], x: int, y: int, stone: str) -> bool:
    """True when placing ``stone`` on the empty point ``(x, y)`` makes five or more."""
    if board[y][x] != EMPTY:
        return False
    for dx, dy in _DIRECTIONS:
        total = 1
        for sign in (1, -1):
            cx, cy = x + dx * sign, y + dy * sign
            while 0 <= cx < SIZE and 0 <= cy < SIZE and board[cy][cx] == stone:
                total += 1
                cx += dx * sign
                cy += dy * sign
        if total >= 5:
            return True
    return False


def validate_position(board: tuple[str, ...], side: str) -> None:
    """Reject finished games and stone counts that cannot arise with black moving first."""
    black, white = count_stones(board)
    if abs(black - white) > 1:
        raise ValueError("stone counts are invalid")
    expected = "black" if black == white else "white" if black == white + 1 else None
    if expected != side:
        raise ValueError("side does not match stone counts")
    if black + white >= SIZE * SIZE or has_five(board):
        raise ValueError("game is already over")


def engine_stones(board: tuple[str, ...], side: str) -> list[tuple[int, int, int]]:
    """Stones as Piskvork ``(x, y, owner)``; owner 1 = side to move, 2 = opponent.

    The order alternates so Rapfi never has to insert a pass: the player who moved first
    comes first, and the last stone always belongs to the opponent of the side to move.
    """
    mover = SIDES[side]
    mine: list[tuple[int, int, int]] = []
    theirs: list[tuple[int, int, int]] = []
    for y, row in enumerate(board):
        for x, colour in enumerate(row):
            if colour == EMPTY:
                continue
            (mine if colour == mover else theirs).append(
                (x, y, 1 if colour == mover else 2)
            )
    ordered: list[tuple[int, int, int]] = []
    # The opponent always moved last, so the sequence ends with an opponent stone.
    if len(theirs) > len(mine):
        first, second = theirs, mine
    else:
        first, second = mine, theirs
    for index in range(len(first)):
        ordered.append(first[index])
        if index < len(second):
            ordered.append(second[index])
    return ordered


def point_text(x: int, y: int) -> str:
    """Rapfi's ``I8`` style label for ``x=8, y=7``."""
    return f"{_LETTERS[x]}{y + 1}"


def parse_point_text(token: str) -> Coord | None:
    """Inverse of :func:`point_text`; ``None`` when the token is not a board point."""
    if len(token) < 2 or token[0].upper() not in _LETTERS or not (token[1:].isascii() and token[1:].isdigit()):
        return None
    x = _LETTERS.index(token[0].upper())
    y = int(token[1:]) - 1
    if not 0 <= y < SIZE:
        return None
    return x, y
