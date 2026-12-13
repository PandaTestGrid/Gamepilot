"""Real acceptance for the built archives: relocate, verify, run the real KataGo engine.

Skipped while ``dist/`` has not been built. Run it directly for a JSON report::

    engine/.venv/Scripts/python.exe extensions/go/tests/test_package_smoke.py
"""

import hashlib
import json
import os
import subprocess
import sys
import tempfile
import time
import zipfile
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[1]
for path in (ROOT, Path(__file__).resolve().parent):
    if str(path) not in sys.path:
        sys.path.insert(0, str(path))

from helpers import make_board

DIST = ROOT / "dist"
COMPONENT = DIST / "katago-go-1.0.0-win32-x86_64.zip"
EXTENSION = DIST / "go-extension-1.0.0.zip"

pytestmark = pytest.mark.skipif(
    not COMPONENT.is_file() or not EXTENSION.is_file(),
    reason="dist archives not built yet",
)

W, B = "o", "x"


def stones(size, **groups):
    """``stones(9, x=["E5"], o=["D4"])`` with GTP vertices -> board rows."""
    columns = "ABCDEFGHJKLMNOPQRST"
    rows = [["."] * size for _ in range(size)]
    for char, vertices in groups.items():
        for vertex in vertices:
            rows[size - int(vertex[1:])][columns.index(vertex[0])] = char
    return ["".join(row) for row in rows]


#: white pair E5/E6 in the centre has one liberty left (E4): black captures it
CENTER = {
    "o": ["E5", "E6", "C3", "G3", "C7", "G7"],
    "x": ["D5", "D6", "F5", "F6", "E7"],
}
#: the same fight with the colours swapped: white to move captures at E4
CENTER_SWAPPED = {"x": CENTER["o"], "o": CENTER["x"]}
#: black is far ahead (white to move cannot save the C3-C4 pair)
BLACK_AHEAD = {
    "o": ["C3", "C4", "G7", "F3"],
    "x": ["B3", "B4", "C5", "D3", "D4", "G4", "E7"],
}
CORNER_ZONE = {2, 3, 4, 14, 15, 16}
E4 = {"x": 4, "y": 5}  # 9 lines: column E = 4, row 4 from the bottom -> y = 9 - 4


def sha256(data):
    return hashlib.sha256(data).hexdigest()


def request(request_id, board, side, **overrides):
    payload = {"board": board, "side": side, "komi": 7.5, "rules": "chinese", "visits": 100,
               "multipv": 3, "timeout_ms": 8000}  # fmt: skip
    payload.update(overrides)
    return {"id": request_id, "model": "katago-go", "input": payload}


def package_env(**extra):
    env = {
        key: value
        for key, value in os.environ.items()
        if not key.upper().startswith(("PYTHON", "GO_", "FAKE_"))
    }
    env["PYTHONNOUSERSITE"] = "1"
    env.update(extra)
    return env


def run_worker(target, manifest, requests, **env):
    python = target / manifest["python"]
    started = time.monotonic()
    run = subprocess.run(
        [str(python), "-B", "-u", str(target / manifest["entry"])],
        input="".join(json.dumps(item) + "\n" for item in requests),
        cwd=str(target),
        env=package_env(**env),
        text=True,
        encoding="utf-8",
        capture_output=True,
        check=False,
        timeout=300,
    )
    assert run.returncode == 0, run.stderr
    lines = [line for line in run.stdout.splitlines() if line.strip()]
    assert len(lines) == len(requests), run.stdout
    return [json.loads(line) for line in lines], run.stderr, time.monotonic() - started


def check_common(response, board, side, lines=3):
    assert "result" in response, response
    result = response["result"]
    assert result["size"] == len(board)
    assert result["board"] == board and result["side"] == side
    assert 0 <= result["winrate"] <= 1
    assert isinstance(result["scoreLead"], (int, float))
    assert result["visits"] >= 1 and result["timeMs"] >= 0 and result["nps"] > 0
    assert 1 <= len(result["lines"]) <= lines
    assert [line["multipv"] for line in result["lines"]] == list(range(1, len(result["lines"]) + 1))
    assert result["lines"][0]["move"] == result["bestMove"]
    for line in result["lines"]:
        assert 0 <= line["winrate"] <= 1 and 1 <= len(line["pv"]) <= 8
        assert line["pv"][0] == line["move"]
    assert result["engine"]["name"] == "KataGo"
    assert result["engine"]["network"].startswith("g170e-b15c192")
    return result


def verify_component(target):
    with zipfile.ZipFile(COMPONENT) as archive:
        archive.extractall(target)
    manifest = json.loads((target / "manifest.json").read_text(encoding="utf-8"))
    assert manifest["schemaVersion"] == 1
    assert manifest["id"] == "katago-go"
    assert manifest["name"] == "KataGo"
    assert manifest["version"] == "1.0.0"
    assert (manifest["platform"], manifest["arch"], manifest["runtime"]) == (
        "win32", "x86_64", "python-stdio",
    )  # fmt: skip
    assert manifest["entry"] == "worker.py"
    assert manifest["python"] == "runtime/python.exe"
    assert manifest["models"] == [{"id": "katago-go", "name": "KataGo"}]
    for name, expected in manifest["checksums"].items():
        assert sha256((target / name).read_bytes()) == expected, name
    for required in (
        "engine/katago-avx2.exe",
        "engine/katago-eigen.exe",
        "engine/analysis.cfg",
        "engine/g170e-b15c192-s1672170752-d466197061.bin.gz",
        "KataGo-LICENSE.txt",
        "Networks-LICENSE.txt",
        "KataGo-Source.txt",
        "go_katago/runtime.py",
        "go_katago/board.py",
        "go_katago/analysis.py",
        "worker.py",
    ):
        assert required in manifest["checksums"], required

    probe = subprocess.run(
        [str(target / manifest["python"]), "-c", "import json,sys;print(json.dumps(sys.path))"],
        cwd=str(target), env=package_env(), text=True, encoding="utf-8",
        capture_output=True, check=False, timeout=120,
    )  # fmt: skip
    assert probe.returncode == 0, probe.stderr
    paths = json.loads(probe.stdout)
    assert all(str(target).lower() in path.lower() for path in paths), paths

    empty19 = make_board(19)
    capture = stones(9, **CENTER)
    swapped = stones(9, **CENTER_SWAPPED)
    ahead = stones(9, **BLACK_AHEAD)
    requests = [
        request(1, empty19, "black"),
        request(2, capture, "black"),
        request(3, swapped, "white"),
        request(4, ahead, "white"),
        request(5, make_board(13), "black", rules="japanese", komi=6.5, multipv=5),
        request(6, empty19, "black", visits=5000, timeout_ms=1000, multipv=1),
        request(7, empty19, "white", komi=0, multipv=2, visits=50),
    ]
    responses, stderr, total = run_worker(target, manifest, requests)
    assert [response["id"] for response in responses] == list(range(1, 8))

    first = check_common(responses[0], empty19, "black")
    x, y = first["bestMove"]["x"], first["bestMove"]["y"]
    assert (x == 9 and y == 9) or (
        min(x, 18 - x) in CORNER_ZONE and min(y, 18 - y) in CORNER_ZONE
    ), first["bestMove"]
    assert 0.25 <= first["winrate"] <= 0.65 and abs(first["scoreLead"]) < 10

    take = check_common(responses[1], capture, "black")
    assert take["bestMove"] == E4, take["lines"][:2]
    assert take["lines"][0]["visits"] > take["lines"][-1]["visits"]

    retake = check_common(responses[2], swapped, "white")
    assert retake["bestMove"] == E4, retake["lines"][:2]
    assert retake["winrate"] < 0.5 and retake["scoreLead"] < 0  # Black's view, White ahead

    white_to_move = check_common(responses[3], ahead, "white")
    assert white_to_move["winrate"] > 0.9 and white_to_move["scoreLead"] > 5  # still Black's view

    thirteen = check_common(responses[4], make_board(13), "black", lines=5)
    assert thirteen["size"] == 13 and len(thirteen["lines"]) >= 3

    capped = check_common(responses[5], empty19, "black", lines=1)
    assert capped["visits"] < 5000 and capped["timeMs"] < 4500

    quick = check_common(responses[6], empty19, "white", lines=2)
    assert quick["timeMs"] < 8000
    timings = {
        "firstRequestMs": responses[0]["result"]["timeMs"],
        "totalSeconds": round(total, 1),
        "visits100": {
            index: (r["result"]["visits"], r["result"]["timeMs"], r["result"]["nps"])
            for index, r in ((1, responses[0]), (2, responses[1]), (5, responses[4]))
        },
        "capped1000ms": (capped["visits"], capped["timeMs"], capped["nps"]),
    }

    # the plain Eigen fallback binary answers on its own
    eigen = target / "engine" / "katago-eigen.exe"
    fallback, _, _ = run_worker(
        target, manifest, [request(1, capture, "black", visits=60)], GO_ENGINE=str(eigen)
    )
    assert check_common(fallback[0], capture, "black")["bestMove"] == E4
    return manifest, timings, stderr


def verify_extension(component_bytes):
    data = EXTENSION.read_bytes()
    with zipfile.ZipFile(EXTENSION) as archive:
        names = set(archive.namelist())
        assert names == {"extension.json", "component.zip"}, names
        assert archive.read("component.zip") == component_bytes, "nested component differs"
        extension = json.loads(archive.read("extension.json"))
    assert extension == {
        "schemaVersion": 1,
        "id": "go",
        "name": "围棋辅助",
        "version": "1.0.0",
        "permissions": ["model.infer", "storage", "vision.read", "device.input"],
        "panels": [{"id": "board", "title": "围棋", "view": "go.assistant.v1", "location": "right"}],
        "commands": [{"id": "open-board", "title": "打开围棋辅助", "panel": "board"}],
        "component": "component.zip",
        "modelComponent": "katago-go",
        "checksums": {"component.zip": sha256(component_bytes)},
    }
    assert len(data) <= 128 * 1024**2
    return {"archive": str(EXTENSION), "bytes": len(data), "sha256": sha256(data)}


def verify():
    component_bytes = COMPONENT.read_bytes()
    with tempfile.TemporaryDirectory(prefix="go-smoke-") as folder:
        target = Path(folder) / "package"
        target.mkdir()
        manifest, timings, stderr = verify_component(target)
        assert not (target / "engine" / "analysis_logs").exists()
    extension = verify_extension(component_bytes)
    return {
        "component": {
            "archive": str(COMPONENT),
            "bytes": len(component_bytes),
            "sha256": sha256(component_bytes),
            "files": len(manifest["checksums"]),
            "stderr": stderr,
            "timings": timings,
        },
        "extension": extension,
    }


def test_packaged_component_runs_real_engine():
    report = verify()
    assert report["component"]["files"] > 500
    assert report["extension"]["bytes"] > 1_000_000


if __name__ == "__main__":
    print(json.dumps(verify(), ensure_ascii=False, indent=2))
