"""Runtime cases driven by the deterministic fake KataGo analysis engine."""

import json
from pathlib import Path

import pytest
from go_katago.analysis import EngineError
from go_katago.runtime import Runtime
from helpers import SMALL, make_board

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
    instance = Runtime(tmp_path / "engine", FAKE, threads=3)
    yield instance
    instance.close()


def request(**overrides):
    payload = {
        "board": SMALL,
        "side": "black",
        "komi": 7.5,
        "rules": "chinese",
        "visits": 50,
        "multipv": 3,
        "timeout_ms": 1000,
    }
    payload.update(overrides)
    return payload


def sent(log):
    return [json.loads(line) for line in log.read_text(encoding="utf-8").splitlines()]


def queries(log):
    return [item for item in sent(log) if "boardXSize" in item]


def test_infer_returns_analysis_in_contract_shape(runtime):
    result = runtime.infer("katago-go", request())
    assert set(result) == {
        "size", "board", "side", "bestMove", "winrate", "scoreLead", "visits",
        "timeMs", "nps", "lines", "engine",
    }  # fmt: skip
    assert result["size"] == 9
    assert result["board"] == SMALL
    assert result["side"] == "black"
    assert result["bestMove"] == {"x": 4, "y": 4}
    assert result["winrate"] == pytest.approx(0.62)
    assert result["scoreLead"] == pytest.approx(3.5)
    assert result["visits"] == 50
    assert isinstance(result["timeMs"], int) and result["timeMs"] >= 0
    assert isinstance(result["nps"], int) and result["nps"] > 0
    assert result["engine"] == {"name": "KataGo", "network": "g170e-b15c192-s1672170752-d466197061"}
    assert [line["multipv"] for line in result["lines"]] == [1, 2, 3]
    first = result["lines"][0]
    assert set(first) == {"multipv", "move", "visits", "winrate", "scoreLead", "pv"}
    assert first["move"] == result["bestMove"]
    assert first["pv"][0] == result["bestMove"]
    assert len(first["pv"]) == 8
    assert all(set(move) == {"x", "y"} for move in first["pv"])
    assert [line["winrate"] for line in result["lines"]] == pytest.approx([0.62, 0.61, 0.6])
    assert [line["visits"] for line in result["lines"]] == [40, 35, 30]
    assert json.dumps(result, allow_nan=False)


def test_multipv_limits_line_count(runtime):
    assert len(runtime.infer("katago-go", request(multipv=2))["lines"]) == 2
    single = runtime.infer("katago-go", request(multipv=1))
    assert [line["multipv"] for line in single["lines"]] == [1]
    assert len(runtime.infer("katago-go", request(multipv=5))["lines"]) == 5


def test_query_carries_position_and_limits_for_black(runtime, log):
    runtime.infer("katago-go", request(visits=77, timeout_ms=2500, komi=6.5, rules="japanese"))
    query = queries(log)[0]
    assert query["initialStones"] == [["B", "C7"], ["W", "G3"]]
    assert query["moves"] == []
    assert query["initialPlayer"] == "B"
    assert (query["boardXSize"], query["boardYSize"]) == (9, 9)
    assert query["rules"] == "japanese"
    assert query["komi"] == 6.5
    assert query["maxVisits"] == 77
    assert query["analyzeTurns"] == [0]
    assert query["overrideSettings"] == {"maxTime": 2.5, "reportAnalysisWinratesAs": "BLACK"}
    assert query["includeOwnership"] is False and query["includePolicy"] is False


def test_white_to_move_sets_initial_player(runtime, log):
    runtime.infer("katago-go", request(side="white"))
    assert queries(log)[0]["initialPlayer"] == "W"


def test_engine_is_started_with_config_model_and_threads(runtime, log):
    runtime.infer("katago-go", request())
    first = sent(log)[0]
    assert first["action"] == "query_version"
    command = runtime._engine._command(FAKE)
    assert command[2:5] == ["analysis", "-config", str(runtime._engine._config)]
    assert "-model" in command and command[-2] == "-override-config"
    assert command[-1] == (
        "numSearchThreadsPerAnalysisThread=3,numEigenThreadsPerModel=3,nnMaxBatchSize=3"
    )


@pytest.mark.parametrize("side", ["black", "white"])
@pytest.mark.parametrize("rate", ["0.9", "0.1"])
def test_winrate_and_lead_are_black_perspective_for_either_side(monkeypatch, tmp_path, side, rate):
    """The engine is asked for Black's view; the runtime must not flip it for White."""
    monkeypatch.setenv("FAKE_WINRATE", rate)
    instance = Runtime(tmp_path / "engine", FAKE)
    try:
        result = instance.infer("katago-go", request(side=side))
    finally:
        instance.close()
    assert result["winrate"] == pytest.approx(float(rate))
    assert result["lines"][0]["winrate"] == pytest.approx(float(rate))
    assert result["scoreLead"] == pytest.approx(3.5)
    assert result["lines"][0]["scoreLead"] == pytest.approx(3.5)


def test_pass_best_move_and_pass_in_pv(monkeypatch, tmp_path):
    monkeypatch.setenv("FAKE_MODE", "pass")
    instance = Runtime(tmp_path / "engine", FAKE)
    try:
        result = instance.infer("katago-go", request())
    finally:
        instance.close()
    assert result["bestMove"] == "pass"
    assert result["lines"][0]["move"] == "pass"
    assert result["lines"][0]["pv"][0] == "pass"
    assert result["lines"][1]["move"] == {"x": 4, "y": 4}


def test_engine_process_is_reused_between_requests_and_board_sizes(runtime, log):
    runtime.infer("katago-go", request())
    process = runtime._engine._process
    runtime.infer("katago-go", request(board=make_board(19), rules="japanese"))
    runtime.infer("katago-go", request(board=make_board(13), komi=0))
    assert runtime._engine._process is process
    sizes = [query["boardXSize"] for query in queries(log)]
    assert sizes == [9, 19, 13]
    assert sum(1 for item in sent(log) if item.get("action") == "query_version") == 1


def test_best_move_on_empty_19_board_is_tengen_in_fake(runtime):
    result = runtime.infer("katago-go", request(board=make_board(19)))
    assert result["size"] == 19
    assert result["bestMove"] == {"x": 9, "y": 9}


@pytest.mark.parametrize(
    ("model", "message"),
    [
        ("pikafish-uci", "unsupported model; expected katago-go"),
        ("rapfi-gomoku", "unsupported model; expected katago-go"),
        (None, "unsupported model; expected katago-go"),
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
        (request(rule="chinese"), "unknown input field: rule"),
        (request(board="nope"), "board must be 9, 13 or 19 lines square"),
        (request(board=make_board(15)), "board must be 9, 13 or 19 lines square"),
        (request(board=SMALL[:8]), "board must be 9, 13 or 19 lines square"),
        (request(board=["." * 9] * 8 + ["." * 10]), "board must be 9, 13 or 19 lines square"),
        (request(board=["z" * 9] * 9), "board may only contain"),
        (request(side="red"), "invalid side"),
        (request(side=1), "invalid side"),
        (request(side=None), "invalid side"),
        (request(rules="aga"), "unsupported rules"),
        (request(rules=None), "unsupported rules"),
        (request(komi=-1), "komi out of range"),
        (request(komi=15.5), "komi out of range"),
        (request(komi=float("nan")), "komi out of range"),
        (request(komi=float("inf")), "komi out of range"),
        (request(komi="7.5"), "komi must be a number"),
        (request(komi=True), "komi must be a number"),
        (request(komi=6.75), "komi must be a multiple of 0.5"),
        (request(visits=0), "visits must be between 1 and 5000"),
        (request(visits=5001), "visits must be between 1 and 5000"),
        (request(visits=True), "visits must be an integer"),
        (request(visits=10.5), "visits must be an integer"),
        (request(multipv=0), "multipv must be between 1 and 5"),
        (request(multipv=6), "multipv must be between 1 and 5"),
        (request(timeout_ms=499), "timeout_ms must be between 500 and 60000"),
        (request(timeout_ms=60001), "timeout_ms must be between 500 and 60000"),
        (request(timeout_ms="1000"), "timeout_ms must be an integer"),
    ],
)
def test_rejects_invalid_input(runtime, payload, message):
    with pytest.raises(ValueError, match=message):
        runtime.infer("katago-go", payload)


def test_accepts_all_limits(runtime):
    for visits, multipv, timeout_ms, komi in ((1, 1, 500, 0), (5000, 5, 60000, 15)):
        result = runtime.infer(
            "katago-go",
            request(visits=visits, multipv=multipv, timeout_ms=timeout_ms, komi=komi),
        )
        assert len(result["lines"]) == multipv


def test_defaults_when_optional_fields_are_missing(runtime, log):
    result = runtime.infer("katago-go", {"board": SMALL, "side": "black"})
    assert len(result["lines"]) == 3
    query = queries(log)[0]
    assert query["komi"] == 7.5 and query["rules"] == "chinese"
    assert query["maxVisits"] == 100
    assert query["overrideSettings"]["maxTime"] == 5.0


def test_integral_komi_is_accepted(runtime, log):
    runtime.infer("katago-go", request(komi=7))
    runtime.infer("katago-go", request(komi=0.5))
    assert [query["komi"] for query in queries(log)] == [7.0, 0.5]


def test_invalid_input_never_starts_the_engine(runtime, log):
    with pytest.raises(ValueError, match="unsupported rules"):
        runtime.infer("katago-go", request(rules="aga"))
    assert not log.exists()


def test_close_is_idempotent_and_restarts(tmp_path):
    instance = Runtime(tmp_path / "engine", FAKE)
    try:
        assert instance.infer("katago-go", request())["bestMove"] == {"x": 4, "y": 4}
        instance.close()
        instance.close()
        assert instance.infer("katago-go", request())["bestMove"] == {"x": 4, "y": 4}
    finally:
        instance.close()


def test_restarts_after_engine_process_dies(tmp_path):
    instance = Runtime(tmp_path / "engine", FAKE)
    try:
        instance.infer("katago-go", request())
        process = instance._engine._process
        assert process is not None
        process.kill()
        process.wait(timeout=10)
        assert instance.infer("katago-go", request())["bestMove"] == {"x": 4, "y": 4}
    finally:
        instance.close()


def test_search_timeout_raises_and_kills_the_engine(monkeypatch, tmp_path):
    monkeypatch.setenv("FAKE_MODE", "silent")
    instance = Runtime(tmp_path / "engine", FAKE, search_grace=SILENT_GRACE)
    try:
        with pytest.raises(TimeoutError, match="engine search timed out"):
            instance.infer("katago-go", request(timeout_ms=500))
        assert instance._engine._process is None
    finally:
        instance.close()


def test_overdue_search_is_terminated_and_returns_partial_result(monkeypatch, tmp_path, log):
    monkeypatch.setenv("FAKE_MODE", "hang")
    instance = Runtime(tmp_path / "engine", FAKE, search_grace=SILENT_GRACE)
    try:
        result = instance.infer("katago-go", request(timeout_ms=500))
        assert result["bestMove"] == {"x": 4, "y": 4}
        terminate = [item for item in sent(log) if item.get("action") == "terminate"]
        assert len(terminate) == 1
        assert terminate[0]["terminateId"] == queries(log)[0]["id"]
        assert instance._engine._process is not None  # engine survives a clean terminate
    finally:
        instance.close()


def test_stale_answers_for_other_queries_are_skipped(monkeypatch, tmp_path):
    monkeypatch.setenv("FAKE_MODE", "stale")
    instance = Runtime(tmp_path / "engine", FAKE)
    try:
        assert instance.infer("katago-go", request())["bestMove"] == {"x": 4, "y": 4}
    finally:
        instance.close()


@pytest.mark.parametrize(
    ("mode", "message"),
    [
        ("error", "engine reported: Must be a integer or half-integer"),
        ("badjson", "engine sent invalid JSON"),
        ("occupied", "engine returned an occupied point"),
        ("empty", "engine returned no moves"),
        ("weird", "engine returned an invalid move"),
    ],
)
def test_bad_engine_output_is_a_protocol_error(monkeypatch, tmp_path, mode, message):
    monkeypatch.setenv("FAKE_MODE", mode)
    instance = Runtime(tmp_path / "engine", FAKE)
    try:
        with pytest.raises(EngineError, match=message):
            instance.infer("katago-go", request())
        # a bad answer discards the process; the next healthy request works again
        monkeypatch.setenv("FAKE_MODE", "normal")
        assert instance.infer("katago-go", request())["bestMove"] == {"x": 4, "y": 4}
    finally:
        instance.close()


def test_missing_engine_files_are_value_errors(tmp_path):
    instance = Runtime(tmp_path / "engine", tmp_path / "missing_engine.py")
    with pytest.raises(ValueError, match="engine not found"):
        instance.infer("katago-go", request())
    packaged = Runtime(tmp_path / "engine")
    with pytest.raises(ValueError, match="engine config not found"):
        packaged.infer("katago-go", request())
    (tmp_path / "engine").mkdir()
    (tmp_path / "engine" / "analysis.cfg").write_text("", encoding="utf-8")
    with pytest.raises(ValueError, match="engine not found"):
        Runtime(tmp_path / "engine").infer("katago-go", request())
    (tmp_path / "engine" / "katago-eigen.exe").write_bytes(b"")
    with pytest.raises(ValueError, match="network not found"):
        Runtime(tmp_path / "engine").infer("katago-go", request())


def test_network_name_comes_from_the_packaged_file(tmp_path):
    engine = tmp_path / "engine"
    engine.mkdir()
    (engine / "my-net-b6c96.bin.gz").write_bytes(b"")
    instance = Runtime(engine, FAKE)
    try:
        assert instance.infer("katago-go", request())["engine"]["network"] == "my-net-b6c96"
    finally:
        instance.close()
