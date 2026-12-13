"""Board validation, stone ordering and coordinate helpers."""

import pytest
from gomoku_rapfi.board import (
    engine_stones,
    has_five,
    makes_five,
    parse_board,
    parse_point_text,
    point_text,
    validate_position,
)
from helpers import MIDGAME, make_board


def test_point_text_round_trip_matches_rapfi_labels():
    assert point_text(8, 7) == "I8"
    assert parse_point_text("I8") == (8, 7)
    assert parse_point_text("i8") == (8, 7)
    assert parse_point_text("A1") == (0, 0)
    assert parse_point_text("O15") == (14, 14)
    for x in range(15):
        for y in range(15):
            assert parse_point_text(point_text(x, y)) == (x, y)


@pytest.mark.parametrize("token", ["", "I", "P1", "A0", "A16", "8I", "A1x", "A²", "PASS"])
def test_parse_point_text_rejects_non_points(token):
    assert parse_point_text(token) is None


@pytest.mark.parametrize(
    ("value", "message"),
    [
        ("text", "board must be a list of 15 rows"),
        ([], "board must be a list of 15 rows"),
        (["." * 15] * 14, "board must be a list of 15 rows"),
        (["." * 15] * 14 + ["." * 14], "each board row must be a string of 15 characters"),
        (["." * 15] * 14 + [5], "each board row must be a string of 15 characters"),
        (["." * 15] * 14 + ["." * 14 + "X"], "board may only contain"),
        (["." * 15] * 14 + ["." * 14 + "1"], "board may only contain"),
    ],
)
def test_parse_board_rejects_malformed_boards(value, message):
    with pytest.raises(ValueError, match=message):
        parse_board(value)


def test_parse_board_accepts_valid_board():
    assert parse_board(MIDGAME)[7][7] == "x"


def test_validate_position_side_follows_stone_counts():
    validate_position(parse_board(MIDGAME), "black")
    two_black = parse_board(make_board(black=[(7, 7), (1, 1)], white=[(8, 8)]))
    validate_position(two_black, "white")
    validate_position(parse_board(make_board()), "black")


@pytest.mark.parametrize(
    ("black", "white", "side"),
    [
        ([(7, 7)], [(8, 8)], "white"),
        ([(7, 7), (1, 1)], [(8, 8)], "black"),
        ([(7, 7)], [(8, 8), (2, 2)], "black"),
        ([(7, 7)], [(8, 8), (2, 2)], "white"),
        ([], [(8, 8)], "black"),
    ],
)
def test_validate_position_rejects_side_mismatch(black, white, side):
    with pytest.raises(ValueError, match="side does not match stone counts"):
        validate_position(parse_board(make_board(black, white)), side)


def test_validate_position_rejects_wild_stone_counts():
    board = parse_board(make_board(black=[(0, 0), (1, 1), (2, 2)], white=[(5, 5)]))
    with pytest.raises(ValueError, match="stone counts are invalid"):
        validate_position(board, "white")


def test_validate_position_rejects_finished_games():
    five = make_board(black=[(x, 7) for x in range(3, 8)], white=[(x, 9) for x in range(3, 7)])
    with pytest.raises(ValueError, match="game is already over"):
        validate_position(parse_board(five), "white")
    white_five = make_board(
        black=[(x, 1) for x in (0, 2, 4, 6, 8)],
        white=[(x, 9) for x in range(3, 8)],
    )
    with pytest.raises(ValueError, match="game is already over"):
        validate_position(parse_board(white_five), "black")


def test_overline_counts_as_five_in_freestyle():
    board = parse_board(make_board(black=[(x, 3) for x in range(2, 8)]))
    assert has_five(board)
    assert has_five(board, "x")
    assert not has_five(board, "o")


def test_makes_five_detects_completion_in_every_direction():
    horizontal = parse_board(make_board(black=[(x, 7) for x in range(4, 8)]))
    assert makes_five(horizontal, 8, 7, "x") and makes_five(horizontal, 3, 7, "x")
    assert not makes_five(horizontal, 8, 7, "o")
    assert not makes_five(horizontal, 9, 7, "x")
    diagonal = parse_board(make_board(white=[(i, i + 1) for i in range(1, 5)]))
    assert makes_five(diagonal, 5, 6, "o")
    anti = parse_board(make_board(black=[(10 - i, i) for i in range(1, 5)]))
    assert makes_five(anti, 5, 5, "x")
    assert not makes_five(horizontal, 4, 7, "x")  # occupied point


def test_engine_stones_black_to_move_alternates_ending_with_opponent():
    board = parse_board(make_board(black=[(1, 1), (3, 3)], white=[(2, 2), (4, 4)]))
    stones = engine_stones(board, "black")
    assert [owner for _, _, owner in stones] == [1, 2, 1, 2]
    assert stones[0][:2] == (1, 1)
    assert {(x, y) for x, y, _ in stones} == {(1, 1), (2, 2), (3, 3), (4, 4)}


def test_engine_stones_white_to_move_starts_with_black_opponent():
    board = parse_board(make_board(black=[(1, 1), (3, 3)], white=[(2, 2)]))
    stones = engine_stones(board, "white")
    assert [owner for _, _, owner in stones] == [2, 1, 2]
    owners = {(x, y): owner for x, y, owner in stones}
    assert owners[(1, 1)] == 2 and owners[(3, 3)] == 2 and owners[(2, 2)] == 1


def test_engine_stones_empty_board():
    assert engine_stones(parse_board(make_board()), "black") == []
