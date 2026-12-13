"""Coordinate conversion and board validation (pure functions)."""

import pytest
from go_katago.board import (
    COLUMNS,
    PASS,
    gtp_to_point,
    initial_stones,
    parse_board,
    parse_side,
    point_json,
    point_to_gtp,
)
from helpers import make_board


def test_columns_skip_i():
    assert COLUMNS == "ABCDEFGHJKLMNOPQRST"
    assert "I" not in COLUMNS and len(COLUMNS) == 19


@pytest.mark.parametrize(
    ("size", "x", "y", "text"),
    [
        (19, 0, 0, "A19"),
        (19, 18, 0, "T19"),
        (19, 0, 18, "A1"),
        (19, 18, 18, "T1"),
        (19, 9, 9, "K10"),  # tengen: column K because I is skipped
        (19, 3, 15, "D4"),
        (19, 15, 3, "Q16"),
        (19, 8, 8, "J11"),  # the first column after H is J
        (19, 7, 8, "H11"),
        (13, 0, 0, "A13"),
        (13, 12, 12, "N1"),
        (13, 6, 6, "G7"),
        (13, 3, 9, "D4"),
        (9, 0, 0, "A9"),
        (9, 8, 8, "J1"),
        (9, 4, 4, "E5"),
        (9, 2, 6, "C3"),
        (9, 6, 2, "G7"),
    ],
)
def test_point_to_gtp_and_back(size, x, y, text):
    assert point_to_gtp(x, y, size) == text
    assert gtp_to_point(text, size) == (x, y)


@pytest.mark.parametrize("size", [9, 13, 19])
def test_every_point_round_trips(size):
    seen = set()
    for y in range(size):
        for x in range(size):
            text = point_to_gtp(x, y, size)
            assert text not in seen and not text.startswith("I")
            seen.add(text)
            assert gtp_to_point(text, size) == (x, y)
    assert len(seen) == size * size


def test_gtp_to_point_accepts_lowercase_and_pass():
    assert gtp_to_point("d4", 19) == (3, 15)
    assert gtp_to_point("pass", 19) == PASS
    assert gtp_to_point("PASS", 9) == PASS
    assert gtp_to_point(" Pass ", 13) == PASS


@pytest.mark.parametrize(
    ("text", "size"),
    [("I5", 19), ("K10", 9), ("A20", 19), ("A0", 19), ("J10", 9), ("T", 19), ("", 19), ("5D", 19), (7, 19), (None, 19), ("D-4", 19)],
)
def test_gtp_to_point_rejects_bad_vertices(text, size):
    with pytest.raises(ValueError):
        gtp_to_point(text, size)


@pytest.mark.parametrize(("x", "y", "size"), [(-1, 0, 19), (19, 0, 19), (0, 9, 9), (0, 0, 10)])
def test_point_to_gtp_rejects_outside_points(x, y, size):
    with pytest.raises(ValueError):
        point_to_gtp(x, y, size)


def test_four_corners_and_tengen_on_each_size():
    for size, last in ((9, "J"), (13, "N"), (19, "T")):
        assert point_to_gtp(0, 0, size) == f"A{size}"
        assert point_to_gtp(size - 1, 0, size) == f"{last}{size}"
        assert point_to_gtp(0, size - 1, size) == "A1"
        assert point_to_gtp(size - 1, size - 1, size) == f"{last}1"
    assert [point_to_gtp(s // 2, s // 2, s) for s in (9, 13, 19)] == ["E5", "G7", "K10"]


def test_point_json():
    assert point_json((3, 4)) == {"x": 3, "y": 4}
    assert point_json(PASS) == "pass"


def test_initial_stones_lists_every_stone_with_gtp_vertices():
    board = make_board(9, black=[(2, 6), (4, 4)], white=[(0, 0), (8, 8)])
    assert sorted(initial_stones(tuple(board))) == sorted(
        [["B", "C3"], ["B", "E5"], ["W", "A9"], ["W", "J1"]]
    )
    assert initial_stones(tuple(make_board(19))) == []


@pytest.mark.parametrize("size", [9, 13, 19])
def test_parse_board_accepts_square_boards(size):
    board = make_board(size, black=[(0, 0)], white=[(size - 1, size - 1)])
    assert parse_board(board) == tuple(board)


@pytest.mark.parametrize(
    "value",
    [
        "nope",
        None,
        [],
        make_board(15),
        make_board(9)[:8],
        make_board(19)[:18],
        ["." * 9] * 8 + ["." * 8],
        ["." * 19] * 9,
        ["." * 9] * 13,
        [["."] * 9] * 9,
        [1] * 9,
    ],
)
def test_parse_board_rejects_bad_shapes(value):
    with pytest.raises(ValueError, match="board must be 9, 13 or 19 lines square"):
        parse_board(value)


@pytest.mark.parametrize("char", ["X", "O", "b", "#", " ", "1"])
def test_parse_board_rejects_bad_characters(char):
    board = make_board(9)
    board[4] = "." * 4 + char + "." * 4
    with pytest.raises(ValueError, match="board may only contain"):
        parse_board(board)


def test_parse_side():
    assert parse_side("black") == "black"
    assert parse_side("white") == "white"
    for bad in ("Black", "b", "red", "", 1, None, ["black"]):
        with pytest.raises(ValueError, match="invalid side"):
            parse_side(bad)
