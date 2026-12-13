"""NDJSON worker envelope cases driven by the fake KataGo analysis engine."""

import json
import os
import subprocess
import sys
from pathlib import Path

import pytest
from helpers import SMALL

PACKAGE = Path(__file__).resolve().parents[1]
WORKER = PACKAGE / "worker.py"
HERE = Path(__file__).resolve().parent
FAKE_ENGINE = HERE / "fake_engine.py"
INPUT = {"board": SMALL, "side": "black", "visits": 20, "multipv": 3, "timeout_ms": 800}
REQUEST = {"id": 1, "model": "katago-go", "input": INPUT}


def worker_env(engine_path):
    environment = {
        key: value
        for key, value in os.environ.items()
        if not key.upper().startswith(("GO_", "FAKE_"))
    }
    environment["GO_ENGINE"] = str(engine_path)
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
            json.dumps({"id": "bad-board", "model": "katago-go", "input": {**INPUT, "board": []}}),
            json.dumps({"id": 3, "model": "pikafish-uci", "input": INPUT}),
            json.dumps({**REQUEST, "id": 4, "extra": 1}),
            json.dumps({**REQUEST, "id": True}),
            json.dumps({"id": 6, "model": "katago-go", "input": {**INPUT, "rules": "aga"}}),
            json.dumps({"id": 7, "model": "katago-go", "input": {**INPUT, "side": "red"}}),
            json.dumps({"id": 8, "model": "katago-go", "input": {**INPUT, "komi": 99}}),
            "not json",
        ]
    )
    assert len(responses) == 9
    assert responses[0]["id"] == 1
    assert responses[0]["result"]["bestMove"] == {"x": 4, "y": 4}
    assert responses[0]["result"]["lines"][0]["pv"][0] == {"x": 4, "y": 4}
    assert responses[1] == {"id": "bad-board", "error": "board must be 9, 13 or 19 lines square"}
    assert responses[2]["id"] == 3 and "katago-go" in responses[2]["error"]
    assert responses[3]["id"] == 4 and "exactly id, model and input" in responses[3]["error"]
    assert responses[4]["id"] is True and "id must be a string or integer" in responses[4]["error"]
    assert responses[5] == {"id": 6, "error": "unsupported rules"}
    assert responses[6] == {"id": 7, "error": "invalid side"}
    assert responses[7] == {"id": 8, "error": "komi out of range"}
    assert responses[8]["id"] is None and isinstance(responses[8]["error"], str)


def test_worker_rejects_oversized_line():
    oversized = json.dumps({**REQUEST, "id": 7, "pad": "x" * 70000})
    responses, _ = run_worker([oversized])
    assert responses[0]["id"] is None
    assert "65536" in responses[0]["error"]


def test_worker_accepts_a_19_line_board_within_the_line_limit():
    board = ["." * 19] * 19
    line = json.dumps({"id": 5, "model": "katago-go", "input": {**INPUT, "board": board}})
    assert len(line.encode("utf-8")) < 65536
    responses, _ = run_worker([line])
    assert responses[0]["result"]["size"] == 19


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
