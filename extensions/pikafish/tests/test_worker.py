"""NDJSON worker envelope cases driven by the fake UCI engine."""

import json
import os
import subprocess
import sys
from pathlib import Path

import pytest

PACKAGE = Path(__file__).resolve().parents[1]
WORKER = PACKAGE / "worker.py"
FAKE_ENGINE = Path(__file__).resolve().parent / "fake_engine.py"
START_FEN = "rnbakabnr/9/1c5c1/p1p1p1p1p/9/9/P1P1P1P1P/1C5C1/9/RNBAKABNR w - - 0 1"
REQUEST = {
    "id": 1,
    "model": "pikafish-uci",
    "input": {"fen": START_FEN, "depth": 10, "multipv": 3},
}


def worker_env(engine_path):
    environment = {
        key: value
        for key, value in os.environ.items()
        if not key.upper().startswith("PIKAFISH")
    }
    environment["PIKAFISH_ENGINE"] = str(engine_path)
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
                {"id": "bad-fen", "model": "pikafish-uci", "input": {"fen": "nope"}}
            ),
            json.dumps({"id": 3, "model": "douzero-int8", "input": REQUEST["input"]}),
            json.dumps(
                {
                    "id": 4,
                    "model": "pikafish-uci",
                    "input": {"fen": START_FEN},
                    "extra": 1,
                }
            ),
            json.dumps(
                {"id": True, "model": "pikafish-uci", "input": {"fen": START_FEN}}
            ),
            "not json",
        ]
    )
    assert len(responses) == 6
    assert responses[0]["id"] == 1
    assert responses[0]["result"]["bestMove"] == "h2e2"
    assert responses[0]["result"]["lines"]
    assert responses[1]["id"] == "bad-fen" and isinstance(responses[1]["error"], str)
    assert responses[2]["id"] == 3 and "pikafish-uci" in responses[2]["error"]
    assert (
        responses[3]["id"] == 4
        and "exactly id, model and input" in responses[3]["error"]
    )
    assert (
        responses[4]["id"] is True
        and "id must be a string or integer" in responses[4]["error"]
    )
    assert responses[5]["id"] is None and isinstance(responses[5]["error"], str)


def test_worker_rejects_oversized_line():
    oversized = json.dumps(
        {
            "id": 7,
            "model": "pikafish-uci",
            "input": {"fen": START_FEN, "depth": 10},
            "pad": "x" * 70000,
        }
    )
    responses, _ = run_worker([oversized])
    assert responses[0]["id"] is None
    assert "65536" in responses[0]["error"]


def test_worker_stdout_carries_only_protocol_lines():
    responses, stderr = run_worker([json.dumps(REQUEST), json.dumps(REQUEST)])
    assert len(responses) == 2
    assert {response["id"] for response in responses} == {1}
    assert all(
        set(response) in ({"id", "result"}, {"id", "error"}) for response in responses
    )
    assert stderr == ""


def test_worker_uses_env_engine_path():
    """Without PIKAFISH_ENGINE the packaged engine directory has no binary."""
    completed = subprocess.run(
        [sys.executable, "-B", "-u", str(WORKER)],
        input=json.dumps(
            {"id": 1, "model": "pikafish-uci", "input": {"fen": START_FEN}}
        )
        + "\n",
        cwd=str(PACKAGE),
        env=worker_env(Path(__file__).resolve().parent / "missing_engine.py"),
        text=True,
        encoding="utf-8",
        capture_output=True,
        check=False,
        timeout=120,
    )
    assert completed.returncode == 0
    response = json.loads(completed.stdout.splitlines()[0])
    assert response["id"] == 1
    assert (
        "engine not found" in response["error"]
        or response["error"] == "model inference failed"
    )


def test_worker_unexpected_failure_is_logged_to_stderr(tmp_path):
    """A dead engine surfaces as the stable generic error, with the detail on stderr."""
    engine = tmp_path / "broken_engine.py"
    engine.write_text("import sys\nsys.exit(3)\n", encoding="utf-8")
    completed = subprocess.run(
        [sys.executable, "-B", "-u", str(WORKER)],
        input=json.dumps(
            {"id": 9, "model": "pikafish-uci", "input": {"fen": START_FEN}}
        )
        + "\n",
        cwd=str(PACKAGE),
        env=worker_env(engine),
        text=True,
        encoding="utf-8",
        capture_output=True,
        check=False,
        timeout=120,
    )
    response = json.loads(completed.stdout.splitlines()[0])
    assert response == {"id": 9, "error": "model inference failed"}
    assert "inference failed" in completed.stderr


@pytest.mark.parametrize("line", ["[]", '"text"', "{}"])
def test_worker_rejects_non_object_requests(line):
    responses, _ = run_worker([line])
    assert responses[0]["id"] is None
    assert isinstance(responses[0]["error"], str)
