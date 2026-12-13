"""Runtime cases driven by the deterministic fake UCI engine."""

from pathlib import Path

import pytest
from pikafish_uci.fen import START_FEN
from pikafish_uci.runtime import Runtime

FAKE_ENGINE = Path(__file__).resolve().parent / "fake_engine.py"
SILENT_ENGINE = Path(__file__).resolve().parent / "fake_engine_silent.py"
REQUEST = {"fen": START_FEN, "depth": 10, "multipv": 3}


@pytest.fixture
def runtime(tmp_path):
    instance = Runtime(tmp_path / "engine", FAKE_ENGINE)
    yield instance
    instance.close()


def test_infer_returns_analysis(runtime):
    result = runtime.infer("pikafish-uci", dict(REQUEST))
    assert result["fen"] == START_FEN
    assert result["bestMove"] == "h2e2"
    assert result["ponder"] == "h7e7"
    assert result["score"] == {"type": "cp", "value": 25}
    assert result["depth"] == 12
    assert result["seldepth"] == 15
    assert result["nodes"] == 1200
    assert result["nps"] == 61000
    assert result["timeMs"] == 20
    assert result["engine"] == {"name": "Fake Pikafish"}
    assert [line["multipv"] for line in result["lines"]] == [1, 2, 3]
    assert result["lines"][0]["score"] == {"type": "cp", "value": 25}
    assert result["lines"][0]["pv"] == ["h2e2", "h7e7"]


def test_infer_accepts_all_limits(runtime):
    result = runtime.infer(
        "pikafish-uci",
        {
            "fen": START_FEN,
            "depth": 4,
            "multipv": 1,
            "threads": 1,
            "hash_mb": 16,
            "movetime_ms": 1,
        },
    )
    assert len(result["lines"]) == 1


def test_infer_without_options_uses_defaults(runtime):
    result = runtime.infer("pikafish-uci", {"fen": START_FEN})
    assert result["bestMove"] == "h2e2"
    assert len(result["lines"]) == 3


@pytest.mark.parametrize(
    ("model", "message"),
    [
        ("douzero-int8", "unsupported model; expected pikafish-uci"),
        (None, "unsupported model; expected pikafish-uci"),
    ],
)
def test_rejects_other_models(runtime, model, message):
    with pytest.raises(ValueError, match=message):
        runtime.infer(model, dict(REQUEST))


@pytest.mark.parametrize(
    ("payload", "message"),
    [
        ([], "input must be an object"),
        ({}, "input.fen is required"),
        ({"fen": START_FEN, "extra": 1}, "unknown input field: extra"),
        ({"fen": "not a fen"}, "fen must have exactly 6 fields"),
        ({"fen": START_FEN, "depth": 3}, "depth must be between 4 and 40"),
        ({"fen": START_FEN, "depth": 41}, "depth must be between 4 and 40"),
        ({"fen": START_FEN, "depth": True}, "depth must be an integer"),
        ({"fen": START_FEN, "depth": 12.5}, "depth must be an integer"),
        ({"fen": START_FEN, "multipv": 0}, "multipv must be between 1 and 8"),
        ({"fen": START_FEN, "multipv": 9}, "multipv must be between 1 and 8"),
        ({"fen": START_FEN, "threads": 0}, "threads must be between 1 and 8"),
        ({"fen": START_FEN, "hash_mb": 15}, "hash_mb must be between 16 and 512"),
        (
            {"fen": START_FEN, "movetime_ms": 30001},
            "movetime_ms must be between 0 and 30000",
        ),
    ],
)
def test_rejects_invalid_input(runtime, payload, message):
    with pytest.raises(ValueError, match=message):
        runtime.infer("pikafish-uci", payload)


def test_close_is_idempotent_and_restarts(tmp_path):
    instance = Runtime(tmp_path / "engine", FAKE_ENGINE)
    try:
        assert instance.infer("pikafish-uci", dict(REQUEST))["bestMove"] == "h2e2"
        instance.close()
        instance.close()
        assert instance.infer("pikafish-uci", dict(REQUEST))["bestMove"] == "h2e2"
    finally:
        instance.close()


def test_restarts_after_engine_process_dies(tmp_path):
    instance = Runtime(tmp_path / "engine", FAKE_ENGINE)
    try:
        assert instance.infer("pikafish-uci", dict(REQUEST))["bestMove"] == "h2e2"
        process = instance._engine._process
        assert process is not None
        process.kill()
        process.wait(timeout=10)
        assert instance.infer("pikafish-uci", dict(REQUEST))["bestMove"] == "h2e2"
    finally:
        instance.close()


def test_search_timeout_raises_and_closes(tmp_path):
    instance = Runtime(tmp_path / "engine", SILENT_ENGINE, read_timeout=0.5)
    try:
        with pytest.raises(TimeoutError, match="engine search timed out"):
            instance.infer("pikafish-uci", dict(REQUEST))
    finally:
        instance.close()
