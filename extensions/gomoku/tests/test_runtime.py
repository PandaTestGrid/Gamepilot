"""Runtime cases driven by the deterministic fake Piskvork engine."""

from pathlib import Path

import pytest
from gomoku_rapfi.piskvork import EngineError
from gomoku_rapfi.runtime import Runtime
from helpers import MIDGAME, make_board

HERE = Path(__file__).resolve().parent
FAKE = HERE / "fake_engine.py"
SILENT_GRACE = 0.3


@pytest.fixture
def log(tmp_path, monkeypatch):
    path = tmp_path / "engine.log"
    monkeypatch.setenv("FAKE_LOG", str(path))
    return path


@pytest.fixture
def runtime(tmp_path):
    instance = Runtime(tmp_path / "engine", FAKE)
    yield instance
    instance.close()


def request(**overrides):
    payload = {
        "board": MIDGAME,
        "side": "black",
        "depth": 12,
        "multipv": 3,
        "timeout_ms": 1000,
        "rule": "freestyle",
    }
    payload.update(overrides)
    return payload


def commands(log):
    return log.read_text(encoding="utf-8").splitlines()


def test_infer_returns_analysis_in_contract_shape(runtime):
    result = runtime.infer("rapfi-gomoku", request())
    assert set(result) == {
        "board", "side", "bestMove", "depth", "seldepth", "nodes", "nps",
        "timeMs", "score", "lines", "engine",
    }  # fmt: skip
    assert result["board"] == MIDGAME
    assert result["side"] == "black"
    assert result["bestMove"] == {"x": 8, "y": 7}
    assert (result["depth"], result["seldepth"]) == (12, 20)
    assert result["nodes"] == 1_500_000
    assert result["nps"] == 61_000
    assert result["timeMs"] == 25
    assert result["score"] == {"type": "cp", "value": 40}
    assert result["engine"] == {"name": "Fake Rapfi"}
    assert [line["multipv"] for line in result["lines"]] == [1, 2, 3]
    first = result["lines"][0]
    assert first["pv"][0] == result["bestMove"]
    assert first["score"] == result["score"]
    assert first["depth"] == 12
    assert len(first["pv"]) == 8
    assert all(set(move) == {"x", "y"} for move in first["pv"])


def test_lines_are_ranked_by_score_not_by_engine_print_order(runtime):
    result = runtime.infer("rapfi-gomoku", request())
    assert [line["pv"][0] for line in result["lines"]] == [
        {"x": 8, "y": 7},
        {"x": 6, "y": 7},
        {"x": 7, "y": 8},
    ]
    assert [line["score"]["value"] for line in result["lines"]] == [40, 0, -20]


def test_multipv_limits_line_count(runtime):
    assert len(runtime.infer("rapfi-gomoku", request(multipv=2))["lines"]) == 2
    single = runtime.infer("rapfi-gomoku", request(multipv=1))
    assert [line["multipv"] for line in single["lines"]] == [1]
    assert single["lines"][0]["pv"][0] == single["bestMove"]
    assert len(runtime.infer("rapfi-gomoku", request(multipv=5))["lines"]) == 5


def test_best_move_skips_occupied_points(runtime):
    board = make_board(black=[(8, 7)], white=[(7, 7)])
    result = runtime.infer("rapfi-gomoku", request(board=board))
    assert result["bestMove"] == {"x": 6, "y": 7}


@pytest.mark.parametrize(
    ("eval_text", "score"),
    [
        ("+M5", {"type": "mate", "value": 3}),
        ("+M1", {"type": "mate", "value": 1}),
        ("-M4", {"type": "mate", "value": -2}),
        ("-M2", {"type": "mate", "value": -1}),
        ("-300", {"type": "cp", "value": -300}),
    ],
)
@pytest.mark.parametrize("side", ["black", "white"])
def test_score_is_passed_through_from_the_side_to_move(monkeypatch, tmp_path, eval_text, score, side):
    """Rapfi already reports from the side to move, so no sign flip may be applied."""
    monkeypatch.setenv("FAKE_EVAL", eval_text)
    board = (
        MIDGAME if side == "black" else make_board(black=[(7, 7), (1, 1)], white=[(8, 8)])
    )
    instance = Runtime(tmp_path / "engine", FAKE)
    try:
        result = instance.infer("rapfi-gomoku", request(board=board, side=side))
    finally:
        instance.close()
    assert result["score"] == score
    assert result["lines"][0]["score"] == score


def test_protocol_sequence_and_colour_mapping_for_black(runtime, log):
    runtime.infer("rapfi-gomoku", request(depth=9, multipv=4, timeout_ms=1500))
    sent = commands(log)
    assert sent[0] == "START 15"
    assert "ABOUT" in sent
    start = sent.index("YXBOARD", sent.index("INFO rule 0"))
    assert sent[sent.index("INFO rule 0") + 1 : start] == [
        "INFO timeout_turn 1500",
        "INFO max_depth 9",
    ]
    # black (x) is the side to move -> owner 1; the last stone is the opponent's
    assert sent[start:] == ["YXBOARD", "7,7,1", "8,8,2", "DONE", "YXNBEST 4"]
    assert sent.count("START 15") == 2  # handshake + per-analysis reset


def test_white_to_move_maps_white_to_owner_one(runtime, log):
    board = make_board(black=[(7, 7), (1, 1)], white=[(8, 8)])
    runtime.infer("rapfi-gomoku", request(board=board, side="white", multipv=1))
    sent = commands(log)
    assert sent[sent.index("YXBOARD") :] == [
        "YXBOARD",
        "1,1,2",
        "8,8,1",
        "7,7,2",
        "DONE",
        "YXNBEST 1",
    ]


def test_every_analysis_resets_and_reloads_the_board(runtime, log):
    runtime.infer("rapfi-gomoku", request())
    runtime.infer("rapfi-gomoku", request(board=make_board(), multipv=2))
    sent = commands(log)
    assert sent.count("YXBOARD") == 2
    assert sent.count("START 15") == 3
    assert sent[-3:] == ["YXBOARD", "DONE", "YXNBEST 2"]


def test_sync_resends_about_when_the_engine_swallows_it(monkeypatch, tmp_path, log):
    monkeypatch.setenv("FAKE_MODE", "flaky")
    instance = Runtime(tmp_path / "engine", FAKE)
    try:
        assert instance.infer("rapfi-gomoku", request())["bestMove"] == {"x": 8, "y": 7}
        assert instance.infer("rapfi-gomoku", request())["bestMove"] == {"x": 8, "y": 7}
    finally:
        instance.close()
    assert commands(log).count("ABOUT") >= 4


def test_trivial_position_without_search_output_wins_with_mate_one(monkeypatch, tmp_path):
    monkeypatch.setenv("FAKE_MODE", "nosearch")
    instance = Runtime(tmp_path / "engine", FAKE)
    try:
        board = make_board(
            black=[(4, 7), (5, 7), (6, 7), (7, 7)],
            white=[(3, 7), (0, 0), (14, 0), (0, 14)],
        )
        # fake always answers 8,7 which completes the five for black
        result = instance.infer("rapfi-gomoku", request(board=board))
        assert result["bestMove"] == {"x": 8, "y": 7}
        assert result["score"] == {"type": "mate", "value": 1}
        assert result["lines"] == [
            {
                "multipv": 1,
                "depth": 0,
                "seldepth": 0,
                "score": {"type": "mate", "value": 1},
                "pv": [{"x": 8, "y": 7}],
            }
        ]
        assert (result["nodes"], result["nps"]) == (0, 0)
        quiet = instance.infer("rapfi-gomoku", request(board=make_board(), multipv=3))
        assert quiet["score"] == {"type": "cp", "value": 0}
        assert quiet["lines"][0]["pv"] == [{"x": 8, "y": 7}]
        assert quiet["timeMs"] >= 0
    finally:
        instance.close()


@pytest.mark.parametrize(
    ("model", "message"),
    [
        ("pikafish-uci", "unsupported model; expected rapfi-gomoku"),
        (None, "unsupported model; expected rapfi-gomoku"),
    ],
)
def test_rejects_other_models(runtime, model, message):
    with pytest.raises(ValueError, match=message):
        runtime.infer(model, request())


def _without(name):
    payload = request()
    del payload[name]
    return payload


@pytest.mark.parametrize(
    ("payload", "message"),
    [
        ([], "input must be an object"),
        ("x", "input must be an object"),
        ({}, "input.board is required"),
        (_without("side"), "input.side is required"),
        (request(extra=1), "unknown input field: extra"),
        (request(rule="renju"), "unsupported rule"),
        (request(rule=None), "unsupported rule"),
        (request(board="nope"), "board must be a list of 15 rows"),
        (request(board=MIDGAME[:14]), "board must be a list of 15 rows"),
        (request(board=["." * 14] * 15), "each board row must be a string of 15"),
        (request(board=["z" * 15] * 15), "board may only contain"),
        (request(side="red"), "side must be black or white"),
        (request(side=1), "side must be black or white"),
        (request(side="white"), "side does not match stone counts"),
        (
            request(board=make_board(black=[(0, 0), (1, 1), (2, 2)], white=[(5, 5)])),
            "stone counts are invalid",
        ),
        (
            request(
                board=make_board(
                    black=[(x, 7) for x in range(3, 8)], white=[(x, 9) for x in range(3, 7)]
                ),
                side="white",
            ),
            "game is already over",
        ),
        (request(depth=3), "depth must be between 4 and 40"),
        (request(depth=41), "depth must be between 4 and 40"),
        (request(depth=True), "depth must be an integer"),
        (request(depth=12.5), "depth must be an integer"),
        (request(multipv=0), "multipv must be between 1 and 5"),
        (request(multipv=6), "multipv must be between 1 and 5"),
        (request(timeout_ms=499), "timeout_ms must be between 500 and 60000"),
        (request(timeout_ms=60001), "timeout_ms must be between 500 and 60000"),
        (request(timeout_ms="1000"), "timeout_ms must be an integer"),
    ],
)
def test_rejects_invalid_input(runtime, payload, message):
    with pytest.raises(ValueError, match=message):
        runtime.infer("rapfi-gomoku", payload)


def test_accepts_all_limits(runtime):
    for depth, multipv, timeout_ms in ((4, 1, 500), (40, 5, 60000)):
        result = runtime.infer(
            "rapfi-gomoku",
            request(depth=depth, multipv=multipv, timeout_ms=timeout_ms),
        )
        assert len(result["lines"]) == multipv


def test_defaults_when_optional_fields_are_missing(runtime, log):
    payload = {"board": MIDGAME, "side": "black"}
    result = runtime.infer("rapfi-gomoku", payload)
    assert len(result["lines"]) == 3
    sent = commands(log)
    assert "INFO timeout_turn 3000" in sent and "INFO max_depth 16" in sent


def test_invalid_input_never_starts_the_engine(runtime, log):
    with pytest.raises(ValueError, match="unsupported rule"):
        runtime.infer("rapfi-gomoku", request(rule="renju"))
    assert not log.exists()


def test_close_is_idempotent_and_restarts(tmp_path):
    instance = Runtime(tmp_path / "engine", FAKE)
    try:
        assert instance.infer("rapfi-gomoku", request())["bestMove"] == {"x": 8, "y": 7}
        instance.close()
        instance.close()
        assert instance.infer("rapfi-gomoku", request())["bestMove"] == {"x": 8, "y": 7}
    finally:
        instance.close()


def test_restarts_after_engine_process_dies(tmp_path):
    instance = Runtime(tmp_path / "engine", FAKE)
    try:
        instance.infer("rapfi-gomoku", request())
        process = instance._engine._process
        assert process is not None
        process.kill()
        process.wait(timeout=10)
        assert instance.infer("rapfi-gomoku", request())["bestMove"] == {"x": 8, "y": 7}
    finally:
        instance.close()


def test_search_timeout_raises_and_closes(monkeypatch, tmp_path):
    monkeypatch.setenv("FAKE_MODE", "silent")
    instance = Runtime(tmp_path / "engine", FAKE, search_grace=SILENT_GRACE)
    try:
        with pytest.raises(TimeoutError, match="engine search timed out"):
            instance.infer("rapfi-gomoku", request(timeout_ms=500))
        assert instance._engine._process is None
    finally:
        instance.close()


def test_engine_error_line_is_a_protocol_error(monkeypatch, tmp_path):
    monkeypatch.setenv("FAKE_MODE", "error")
    instance = Runtime(tmp_path / "engine", FAKE)
    try:
        with pytest.raises(EngineError, match="engine reported: ERROR Unsupported rule"):
            instance.infer("rapfi-gomoku", request())
    finally:
        instance.close()


def test_missing_engine_binary_is_a_value_error(tmp_path):
    instance = Runtime(tmp_path / "engine", tmp_path / "missing_engine.py")
    with pytest.raises(ValueError, match="engine not found"):
        instance.infer("rapfi-gomoku", request())
    packaged = Runtime(tmp_path / "engine")
    with pytest.raises(ValueError, match="engine config not found"):
        packaged.infer("rapfi-gomoku", request())
    (tmp_path / "engine").mkdir()
    (tmp_path / "engine" / "config.toml").write_text("", encoding="utf-8")
    with pytest.raises(ValueError, match="engine not found"):
        Runtime(tmp_path / "engine").infer("rapfi-gomoku", request())
