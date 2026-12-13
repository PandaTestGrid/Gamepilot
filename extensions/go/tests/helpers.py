"""Shared helpers for building boards in tests."""


def make_board(size=19, black=(), white=()):
    rows = [["."] * size for _ in range(size)]
    for x, y in black:
        rows[y][x] = "x"
    for x, y in white:
        rows[y][x] = "o"
    return ["".join(row) for row in rows]


#: black and white one stone each on a 9-line board, black to move
SMALL = make_board(9, black=[(2, 2)], white=[(6, 6)])
