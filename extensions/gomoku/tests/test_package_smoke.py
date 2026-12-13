"""Real acceptance for the built archives: relocate, verify, run the real Rapfi engine.

Skipped while ``dist/`` has not been built. Run it directly for a JSON report::

    engine/.venv/Scripts/python.exe extensions/gomoku/tests/test_package_smoke.py
"""

import hashlib
import json
import os
import platform
import subprocess
import sys
import tempfile
import zipfile
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[1]
for path in (ROOT, Path(__file__).resolve().parent):
    if str(path) not in sys.path:
        sys.path.insert(0, str(path))

from helpers import MIDGAME, make_board

DIST = ROOT / "dist"
if sys.platform == "win32":
    TARGET = ("win32", "x86_64")
    EXTENSION_SUFFIX = ""
elif sys.platform == "darwin":
    TARGET = ("darwin", "arm64" if platform.machine().lower() == "arm64" else "x86_64")
    EXTENSION_SUFFIX = "-macos-arm64" if TARGET[1] == "arm64" else "-macos-x86_64"
else:
    TARGET = ("linux", "x86_64")
    EXTENSION_SUFFIX = "-linux-x86_64"
COMPONENT = DIST / f"rapfi-gomoku-1.0.0-{TARGET[0]}-{TARGET[1]}.zip"
EXTENSION = DIST / f"gomoku-extension-1.0.0{EXTENSION_SUFFIX}.zip"

pytestmark = pytest.mark.skipif(
    not COMPONENT.is_file() or not EXTENSION.is_file(),
    reason="dist archives not built yet",
)

FAR_WHITE = [(0, 0), (14, 0), (0, 14), (14, 14)]
#: name -> (side, board, accepted best moves, expected score type or None)
SCENARIOS = {
    "empty-board": ("black", make_board(), {(x, y) for x in (6, 7, 8) for y in (6, 7, 8)}, None),
    "black-rush-four": (
        "black",
        make_board(
            black=[(4, 7), (5, 7), (6, 7), (7, 7)], white=[(3, 7), (0, 0), (14, 0), (0, 14)]
        ),
        {(8, 7)},
        "mate",
    ),
    "black-live-four": (
        "black",
        make_board(black=[(5, 7), (6, 7), (7, 7), (8, 7)], white=FAR_WHITE),
        {(4, 7), (9, 7)},
        "mate",
    ),
    "black-must-block-white-four": (
        "black",
        make_board(
            black=[(3, 10), (1, 1), (13, 2), (2, 13)],
            white=[(4, 10), (5, 10), (6, 10), (7, 10)],
        ),
        {(8, 10)},
        None,
    ),
    "white-must-block-black-four": (
        "white",
        make_board(
            black=[(4, 3), (5, 3), (6, 3), (7, 3)], white=[(3, 3), (0, 14), (14, 14)]
        ),
        {(8, 3)},
        None,
    ),
}


def sha256(data):
    return hashlib.sha256(data).hexdigest()


def request(name, index, **overrides):
    side, board, _, _ = SCENARIOS[name]
    payload = {
        "board": board,
        "side": side,
        "depth": 16,
        "multipv": 3,
        "timeout_ms": 3000,
        "rule": "freestyle",
    }
    payload.update(overrides)
    return {"id": index, "model": "rapfi-gomoku", "input": payload}


def package_env(target, **extra):
    env = {
        key: value
        for key, value in os.environ.items()
        if not key.upper().startswith(("PYTHON", "GOMOKU", "FAKE_"))
    }
    env["PYTHONNOUSERSITE"] = "1"
    env.update(extra)
    return env


def run_worker(target, manifest, requests, **env):
    python = target / manifest["python"]
    run = subprocess.run(
        [str(python), "-B", "-u", str(target / manifest["entry"])],
        input="".join(json.dumps(item) + "\n" for item in requests),
        cwd=str(target),
        env=package_env(target, **env),
        text=True,
        encoding="utf-8",
        capture_output=True,
        check=False,
        timeout=240,
    )
    assert run.returncode == 0, run.stderr
    lines = [line for line in run.stdout.splitlines() if line.strip()]
    assert len(lines) == len(requests), run.stdout
    return [json.loads(line) for line in lines], run.stderr


def check_result(name, response):
    _, board, accepted, score_type = SCENARIOS[name]
    assert "result" in response, response
    result = response["result"]
    move = (result["bestMove"]["x"], result["bestMove"]["y"])
    assert move in accepted, (name, move)
    assert result["board"] == board
    assert result["score"]["type"] in {"cp", "mate"}
    if score_type:
        assert result["score"]["type"] == score_type, (name, result["score"])
        assert result["score"]["value"] > 0
    assert result["lines"], name
    assert result["lines"][0]["pv"][0] == result["bestMove"]
    assert result["lines"][0]["score"] == result["score"]
    assert [line["multipv"] for line in result["lines"]] == list(
        range(1, len(result["lines"]) + 1)
    )
    assert all(1 <= len(line["pv"]) <= 8 for line in result["lines"])
    assert result["engine"]["name"] == "Rapfi"
    assert result["timeMs"] < 8000
    return result


def verify_component(target):
    with zipfile.ZipFile(COMPONENT) as archive:
        archive.extractall(target)
    manifest = json.loads((target / "manifest.json").read_text(encoding="utf-8"))
    assert manifest["schemaVersion"] == 1
    assert manifest["id"] == "rapfi-gomoku"
    assert manifest["name"] == "Rapfi"
    assert manifest["version"] == "1.0.0"
    assert (manifest["platform"], manifest["arch"], manifest["runtime"]) == (
        TARGET[0],
        TARGET[1],
        "python-stdio",
    )
    assert manifest["entry"] == "worker.py"
    expected_python = "runtime/python.exe" if TARGET[0] == "win32" else "runtime/bin/python3"
    assert manifest["python"] == expected_python
    assert manifest["models"] == [{"id": "rapfi-gomoku", "name": "Rapfi"}]
    for name, expected in manifest["checksums"].items():
        assert sha256((target / name).read_bytes()) == expected, name
    engine_names = (
        ("engine/pbrain-rapfi-windows-avx2.exe", "engine/pbrain-rapfi-windows-sse.exe")
        if TARGET[0] == "win32"
        else ("engine/pbrain-rapfi",)
    )
    for required in (
        *engine_names,
        "engine/config.toml",
        "engine/mix9svqfreestyle_bsmix.bin.lz4",
        "Copying.txt",
        "AUTHORS",
        "Networks-LICENSE.txt",
        "gomoku_rapfi/runtime.py",
        "worker.py",
    ):
        assert required in manifest["checksums"], required

    if os.name != "nt":
        os.chmod(target / manifest["python"], 0o755)
        for name in engine_names:
            os.chmod(target / name, 0o755)

    probe = subprocess.run(
        [
            str(target / manifest["python"]),
            "-c",
            "import json,sys;print(json.dumps(sys.path))",
        ],
        cwd=str(target),
        env=package_env(target),
        text=True,
        encoding="utf-8",
        capture_output=True,
        check=False,
        timeout=120,
    )
    assert probe.returncode == 0, probe.stderr
    paths = json.loads(probe.stdout)
    # python-build-standalone 会在 sys.path 里放一个空字符串（cwd）；只校验真实路径。
    assert all(not path or str(target).lower() in path.lower() for path in paths), paths

    names = list(SCENARIOS)
    requests = [request(name, index) for index, name in enumerate(names, 1)]
    requests.append(
        {
            "id": 100,
            "model": "rapfi-gomoku",
            "input": {"board": MIDGAME, "side": "black", "depth": 12, "multipv": 5, "timeout_ms": 1500},
        }
    )
    responses, stderr = run_worker(target, manifest, requests)
    results = {
        name: check_result(name, response)
        for name, response in zip(names, responses, strict=False)
    }
    midgame = responses[-1]["result"]
    assert responses[-1]["id"] == 100
    assert len(midgame["lines"]) == 5
    assert midgame["depth"] >= 4 and midgame["nodes"] > 0 and midgame["nps"] > 0
    first_moves = {(line["pv"][0]["x"], line["pv"][0]["y"]) for line in midgame["lines"]}
    assert len(first_moves) == 5
    assert midgame["board"][7][7] == "x"
    assert all(midgame["board"][y][x] == "." for x, y in first_moves)

    if TARGET[0] == "win32":
        # SSE fallback binary must give the same answers on its own.
        sse = target / "engine" / "pbrain-rapfi-windows-sse.exe"
        sse_responses, _ = run_worker(
            target,
            manifest,
            [request("white-must-block-black-four", 1), request("black-rush-four", 2)],
            GOMOKU_ENGINE=str(sse),
        )
        check_result("white-must-block-black-four", sse_responses[0])
        check_result("black-rush-four", sse_responses[1])
    return manifest, results, stderr


def verify_extension(component_bytes):
    data = EXTENSION.read_bytes()
    with zipfile.ZipFile(EXTENSION) as archive:
        names = set(archive.namelist())
        assert names == {"extension.json", "component.zip"}, names
        assert archive.read("component.zip") == component_bytes, (
            "nested component differs from dist archive"
        )
        extension = json.loads(archive.read("extension.json"))
    assert extension == {
        "schemaVersion": 1,
        "id": "gomoku",
        "name": "五子棋辅助",
        "version": "1.0.0",
        "permissions": ["model.infer", "storage", "vision.read", "device.input"],
        "panels": [
            {"id": "board", "title": "五子棋", "view": "gomoku.assistant.v1", "location": "right"}
        ],
        "commands": [{"id": "open-board", "title": "打开五子棋辅助", "panel": "board"}],
        "component": "component.zip",
        "modelComponent": "rapfi-gomoku",
        "checksums": {"component.zip": sha256(component_bytes)},
    }
    assert len(data) <= 128 * 1024**2
    return {"archive": str(EXTENSION), "bytes": len(data), "sha256": sha256(data)}


def verify():
    component_bytes = COMPONENT.read_bytes()
    with tempfile.TemporaryDirectory(prefix="gomoku-smoke-") as folder:
        target = Path(folder) / "package"
        target.mkdir()
        manifest, results, stderr = verify_component(target)
    extension = verify_extension(component_bytes)
    return {
        "component": {
            "archive": str(COMPONENT),
            "bytes": len(component_bytes),
            "sha256": sha256(component_bytes),
            "files": len(manifest["checksums"]),
            "stderr": stderr,
            "results": results,
        },
        "extension": extension,
    }


def test_packaged_component_runs_real_engine():
    report = verify()
    assert report["component"]["files"] > 500
    assert report["extension"]["bytes"] > 1_000_000


if __name__ == "__main__":
    print(json.dumps(verify(), ensure_ascii=False, indent=2))
