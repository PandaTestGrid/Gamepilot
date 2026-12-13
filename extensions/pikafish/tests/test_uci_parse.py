"""Pure ``info`` line parsing cases for the UCI client."""

from pikafish_uci.uci import Info, Score, parse_info


def test_parse_full_multipv_line():
    info = parse_info(
        "info depth 18 seldepth 24 multipv 2 score cp -34 nodes 123456 nps 987654 time 125 pv h2e2 h9g7"
    )
    assert isinstance(info, Info)
    assert info.multipv == 2
    assert info.depth == 18
    assert info.seldepth == 24
    assert info.score == Score(type="cp", value=-34)
    assert info.nodes == 123456
    assert info.nps == 987654
    assert info.time_ms == 125
    assert info.pv == ["h2e2", "h9g7"]


def test_parse_mate_score():
    info = parse_info("info depth 5 score mate 3 pv h2e2")
    assert info.score == Score(type="mate", value=3)
    assert info.multipv == 1
    assert info.pv == ["h2e2"]


def test_parse_mate_score_negative():
    info = parse_info("info depth 7 score mate -2 pv a0a1")
    assert info.score == Score(type="mate", value=-2)


def test_parse_skips_info_string():
    assert parse_info("info string NNUE evaluation using pikafish.nnue") is None


def test_parse_non_info_line():
    assert parse_info("bestmove h2e2") is None
    assert parse_info("readyok") is None
    assert parse_info("info") is None


def test_parse_skips_unknown_fields():
    info = parse_info("info depth 9 currmove h2e2 wdl 10 20 30 score cp 12 pv h2e2")
    assert info.depth == 9
    assert info.score == Score(type="cp", value=12)
    assert info.pv == ["h2e2"]


def test_parse_ignores_malformed_values():
    info = parse_info("info depth x nodes y score cp z time t pv")
    assert info.depth is None
    assert info.nodes is None
    assert info.score is None
    assert info.time_ms is None
    assert info.pv == []


def test_parse_score_bounds_token_ignored():
    info = parse_info("info score cp 20 lowerbound pv h2e2")
    assert info.score == Score(type="cp", value=20)


def test_parse_without_pv_still_reports_depth():
    info = parse_info("info depth 8 nodes 100 time 15")
    assert info.depth == 8
    assert info.nodes == 100
    assert info.time_ms == 15
    assert info.pv == []
