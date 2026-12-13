"""Piskvork/Rapfi line parsing (formats captured from Rapfi 0.43.01)."""

import pytest
from gomoku_rapfi.piskvork import (
    DepthInfo,
    PvLine,
    Score,
    Summary,
    parse_eval,
    parse_message,
    parse_move,
    parse_pv,
)


@pytest.mark.parametrize(
    ("text", "expected"),
    [
        ("374", Score("cp", 374)),
        ("-442", Score("cp", -442)),
        ("+97", Score("cp", 97)),
        ("0", Score("cp", 0)),
        ("+M1", Score("mate", 1)),
        ("+M3", Score("mate", 2)),
        ("+M5", Score("mate", 3)),
        ("+M17", Score("mate", 9)),
        ("-M2", Score("mate", -1)),
        ("-M16", Score("mate", -8)),
        ("-M18", Score("mate", -9)),
    ],
)
def test_parse_eval_maps_plies_to_own_moves(text, expected):
    assert parse_eval(text) == expected


@pytest.mark.parametrize("text", ["", "M5", "+M", "+M*", "-M*", "VAL_NONE", "1.5", "+-3"])
def test_parse_eval_rejects_unusable_values(text):
    assert parse_eval(text) is None


def test_parse_pv_stops_at_first_non_point():
    assert parse_pv("J10 G8 I8") == [(9, 9), (6, 7), (8, 7)]
    assert parse_pv("H9 PASS I7") == [(7, 8)]
    assert parse_pv("") == []


def test_parse_depth_row():
    row = parse_message(
        "MESSAGE Depth 11-16 | Eval -442 | Time 11ms | J10 G8 I8 H8"
    )
    assert isinstance(row, DepthInfo)
    assert (row.line.depth, row.line.seldepth) == (11, 16)
    assert row.line.score == Score("cp", -442)
    assert row.time_ms == 11
    assert row.line.pv == [(9, 9), (6, 7), (8, 7), (7, 7)]


def test_parse_depth_row_mate_and_slow_time():
    row = parse_message("MESSAGE Depth 20-2 | Eval +M3 | Time 3s | G8")
    assert isinstance(row, DepthInfo)
    assert row.line.score == Score("mate", 2)
    assert row.time_ms == 3000
    assert row.line.pv == [(6, 7)]


def test_parse_variation_row():
    row = parse_message("MESSAGE (2) 350 | 16-46 | G10 I7 H9 F11")
    assert isinstance(row, PvLine)
    assert row.multipv == 2
    assert (row.depth, row.seldepth) == (16, 46)
    assert row.score == Score("cp", 350)
    assert row.pv[0] == (6, 9)
    mate = parse_message("MESSAGE (1) -M16 | 20-12 | I6 G7")
    assert isinstance(mate, PvLine)
    assert mate.score == Score("mate", -8)


def test_parse_summary_row_expands_suffixes():
    row = parse_message("MESSAGE Speed 597K | Depth 16-19 | Eval 374 | Node 398K | Time 666ms")
    assert isinstance(row, Summary)
    assert row.nps == 597_000
    assert row.nodes == 398_000
    assert (row.depth, row.seldepth) == (16, 19)
    assert row.score == Score("cp", 374)
    assert row.time_ms == 666
    plain = parse_message("MESSAGE Speed 38000 | Depth 20-2 | Eval +M3 | Node 38 | Time 0ms")
    assert isinstance(plain, Summary)
    assert (plain.nps, plain.nodes, plain.time_ms) == (38000, 38, 0)
    big = parse_message("MESSAGE Speed 2M | Depth 30-40 | Eval 1 | Node 12M | Time 2min")
    assert isinstance(big, Summary)
    assert (big.nps, big.nodes, big.time_ms) == (2_000_000, 12_000_000, 120_000)


@pytest.mark.parametrize(
    "line",
    [
        "OK",
        "7,8",
        "MESSAGE OptiTime 1773ms | MaxTime 1970ms",
        "MESSAGE Load config from \"config.toml\"",
        "MESSAGE REALTIME BEST 8,6",
        "MESSAGE Depth x-y | Eval 1 | Time 1ms | H9",
        "MESSAGE Depth 3-4 | Eval garbage | Time 1ms | H9",
        "Depth 3-4 | Eval 1 | Time 1ms | H9",
        "",
    ],
)
def test_parse_message_ignores_other_lines(line):
    assert parse_message(line) is None


def test_parse_move():
    assert parse_move("8,7") == (8, 7)
    assert parse_move(" 0,14 \n") == (0, 14)
    assert parse_move("15,3") is None
    assert parse_move("MESSAGE 1,2") is None
    assert parse_move("OK") is None


def test_score_sort_key_orders_wins_above_cp_above_losses():
    keys = [
        Score("mate", 1).sort_key(),
        Score("mate", 5).sort_key(),
        Score("cp", 900).sort_key(),
        Score("cp", -900).sort_key(),
        Score("mate", -5).sort_key(),
        Score("mate", -1).sort_key(),
    ]
    assert keys == sorted(keys, reverse=True)
