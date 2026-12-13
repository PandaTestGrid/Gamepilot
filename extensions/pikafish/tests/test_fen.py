"""FEN validation cases for the packaged Pikafish component."""

import pytest
from pikafish_uci.fen import START_FEN, parse_fen, validate_fen


def test_start_fen_is_canonical():
    position = parse_fen(START_FEN)
    assert position.fen == START_FEN
    assert position.side_to_move == "w"
    assert position.halfmove == 0
    assert position.fullmove == 1
    assert len(position.rows) == 10
    assert all(len(row) <= 9 for row in position.rows)


def test_black_to_move_and_fields():
    fen = "rnbakabnr/9/1c5c1/p1p1p1p1p/9/9/P1P1P1P1P/1C5C1/9/RNBAKABNR b - - 12 40"
    position = parse_fen(fen)
    assert position.side_to_move == "b"
    assert position.halfmove == 12
    assert position.fullmove == 40
    assert position.fen == fen


def test_digits_are_canonicalized():
    fen = "111111111/9/9/9/9/9/9/9/9/K1111111k w - - 0 1"
    assert validate_fen(fen) == "9/9/9/9/9/9/9/9/9/K7k w - - 0 1"


@pytest.mark.parametrize(
    ("fen", "message"),
    [
        (None, "fen must be a string"),
        (42, "fen must be a string"),
        ("", "fen must not be empty"),
        ("   ", "fen must not be empty"),
        ("rnbakabnr/9/1c5c1 w - - 0 1", "fen board must have exactly 10 rows"),
        (
            "rnbakabnr/9/1c5c1/p1p1p1p1p/9/9/P1P1P1P1P/1C5C1/9/RNBAKABNR w - 0 1",
            "fen must have exactly 6 fields",
        ),
        (
            "rnbakabnr/9/1c5c1/p1p1p1p1p/9/9/P1P1P1P1P/1C5C1/9/RNBAKABNR x - - 0 1",
            "fen side to move must be w or b",
        ),
        (
            "rnbakabnr/9/1c5c1/p1p1p1p1p/9/9/P1P1P1P1P/1C5C1/9/RNBAKABNR w k - 0 1",
            'fen third field must be "-"',
        ),
        (
            "rnbakabnr/9/1c5c1/p1p1p1p1p/9/9/P1P1P1P1P/1C5C1/9/RNBAKABNR w - k 0 1",
            'fen fourth field must be "-"',
        ),
        (
            "rnbakabnr/9/1c5c1/p1p1p1p1p/9/9/P1P1P1P1P/1C5C1/9/RNBAKABNR w - - -1 1",
            "fen halfmove must be a non-negative integer",
        ),
        (
            "rnbakabnr/9/1c5c1/p1p1p1p1p/9/9/P1P1P1P1P/1C5C1/9/RNBAKABNR w - - 0 0",
            "fen fullmove must be at least 1",
        ),
        (
            "rnbakabnr/9/1c5c1/p1p1p1p1p/9/9/P1P1P1P1P/1C5C1/9/RNBAKABN w - - 0 1",
            "fen row 10 must have exactly 9 squares",
        ),
        (
            "rnbakabnr/9/1c5c1/p1p1p1p1p/9/9/P1P1P1P1P/1C5C1/9/RNBAKABNx w - - 0 1",
            "fen row 10 has invalid character 'x'",
        ),
        (
            "rnbaabnr1/9/1c5c1/p1p1p1p1p/9/9/P1P1P1P1P/1C5C1/9/RNBAKABNR w - - 0 1",
            "fen must contain exactly one K and one k",
        ),
        (
            START_FEN + "x" * 300,
            "fen is too long",
        ),
    ],
)
def test_invalid_fens_raise(fen, message):
    with pytest.raises(ValueError) as excinfo:
        validate_fen(fen)
    assert message in str(excinfo.value)


def test_two_black_kings_rejected():
    fen = "rnbakabn1/9/1c5c1/p1p1p1p1p/9/9/P1P1P1P1P/1C5C1/9/RNBAKABNk w - - 0 1"
    with pytest.raises(ValueError, match="exactly one K and one k"):
        validate_fen(fen)


def test_missing_white_king_rejected():
    fen = "rnbakabnr/9/1c5c1/p1p1p1p1p/9/9/P1P1P1P1P/1C5C1/9/RNBAABN11 w - - 0 1"
    with pytest.raises(ValueError, match="exactly one K and one k"):
        validate_fen(fen)
