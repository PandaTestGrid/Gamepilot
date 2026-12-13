"""Shared helpers for building boards in tests."""

EMPTY_ROW = "." * 15


def make_board(black=(), white=()):
    rows = [list(EMPTY_ROW) for _ in range(15)]
    for x, y in black:
        rows[y][x] = "x"
    for x, y in white:
        rows[y][x] = "o"
    return ["".join(row) for row in rows]


#: black and white one stone each, black to move
MIDGAME = make_board(black=[(7, 7)], white=[(8, 8)])
