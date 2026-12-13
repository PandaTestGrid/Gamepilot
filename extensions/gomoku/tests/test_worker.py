"""NDJSON worker envelope cases driven by the fake Piskvork engine."""

import json
import os
import subprocess
import sys
from pathlib import Path

import pytest
from helpers import MIDGAME, make_board

PACKAGE = Path(__file__).resolve().parents[1]
WORKER = PACKAGE / "worker.py"
HERE = Path(__file__).resolve().parent
FAKE_ENGINE = HERE / "fake_engine.py"
INPUT = {"board": MIDGAME, "side": "black", "depth": 8, "multipv": 3, "timeout_ms": 800}
REQUEST = {"id": 1, "model": "rapfi-gomoku", "input": INPUT}


def worker_env(engine_path):
    environment = {
        key: value
        for key, value in os.environ.items()
        if not key.upper().startswith(("GOMOKU", "FAKE_"))
    }
    environment["GOMOKU_ENGINE"] = str(engine_path)
    return environment


def run_worker(lines, engine_path=FAKE_ENGINE):
    completed = subprocess.run(
        [sys.executable, "-B", "-u", str(WORKER)],
        input="".join(line + "\n" for line in lines),
        cwd=str(PACKAGE),
        env=worker_env(engine_path),
        text=True,
        encoding="utf-8",
        capture_output=True,
        check=False,
        timeout=120,
    )
    assert completed.returncode == 0, completed.stderr
    responses = [json.loads(line) for line in completed.stdout.splitlines()]
    return responses, completed.stderr


def test_worker_success_and_expected_errors():
    responses, _ = run_worker(
        [
            json.dumps(REQUEST),
            json.dumps(
                {"id": "bad-board", "model": "rapfi-gomoku", "input": {**INPUT, "board": []}}
            ),
            json.dumps({"id": 3, "model": "pikafish-uci", "input": INPUT}),
            json.dumps({**REQUEST, "id": 4, "extra": 1}),
            json.dumps({**REQUEST, "id": True}),
            json.dumps(
                {"id": 6, "model": "rapfi-gomoku", "input": {**INPUT, "rule": "renju"}}
            ),
            json.dumps(
                {
                    "id": 7,
                    "model": "rapfi-gomoku",
                    "input": {**INPUT, "board": make_board(black=[(7, 7)]), "side": "black"},
                }
            ),
            "not json",
        ]
    )
    assert len(responses) == 8
    assert responses[0]["id"] == 1
    assert responses[0]["result"]["bestMove"] == {"x": 8, "y": 7}
    assert responses[0]["result"]["lines"][0]["pv"][0] == {"x": 8, "y": 7}
    assert responses[1]["id"] == "bad-board" and "15 rows" in responses[1]["error"]
    assert responses[2]["id"] == 3 and "rapfi-gomoku" in responses[2]["error"]
    assert responses[3]["id"] == 4 and "exactly id, model and input" in responses[3]["error"]
    assert responses[4]["id"] is True and "id must be a string or integer" in responses[4]["error"]
    assert responses[5] == {"id": 6, "error": "unsupported rule"}
    assert responses[6] == {"id": 7, "error": "side does not match stone counts"}
    assert responses[7]["id"] is None and isinstance(responses[7]["error"], str)


def test_worker_rejects_oversized_line():
    oversized = json.dumps({**REQUEST, "id": 7, "pad": "x" * 70000})
    responses, _ = run_worker([oversized])
    assert responses[0]["id"] is None
    assert "65536" in responses[0]["error"]


def test_worker_stdout_carries_only_protocol_lines():
    responses, stderr = run_worker([json.dumps(REQUEST), json.dumps(REQUEST)])
    assert len(responses) == 2
    assert {response["id"] for response in responses} == {1}
    assert all(set(response) in ({"id", "result"}, {"id", "error"}) for response in responses)
    assert stderr == ""


def test_worker_reports_missing_engine():
    responses, _ = run_worker([json.dumps(REQUEST)], HERE / "missing_engine.py")
    assert responses[0]["id"] == 1
    assert "engine not found" in responses[0]["error"]


def test_worker_unexpected_failure_is_logged_to_stderr(tmp_path):
    """A dead engine surfaces as the stable generic error, with the detail on stderr."""
    engine = tmp_path / "broken_engine.py"
    engine.write_text("import sys\nsys.exit(3)\n", encoding="utf-8")
    responses, stderr = run_worker([json.dumps({**REQUEST, "id": 9})], engine)
    assert responses == [{"id": 9, "error": "model inference failed"}]
    assert "inference failed" in stderr
    assert "engine process exited" in stderr


@pytest.mark.parametrize("line", ["[]", '"text"', "{}"])
def test_worker_rejects_non_object_requests(line):
    responses, _ = run_worker([line])
    assert responses[0]["id"] is None
    assert isinstance(responses[0]["error"], str)
