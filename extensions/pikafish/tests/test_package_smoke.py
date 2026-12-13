"""Real acceptance for the built archives: relocate, verify, run the engine.

Skipped while ``dist/`` has not been built. Run it directly for a JSON report::

    engine/.venv/Scripts/python.exe extensions/pikafish/tests/test_package_smoke.py
"""

import hashlib
import json
import os
import platform
import re
import subprocess
import sys
import tempfile
import zipfile
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[1]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

from pikafish_uci.fen import START_FEN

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
COMPONENT = DIST / f"pikafish-uci-1.0.0-{TARGET[0]}-{TARGET[1]}.zip"
EXTENSION = DIST / f"pikafish-extension-1.0.0{EXTENSION_SUFFIX}.zip"
REQUEST = {
    "id": 1,
    "model": "pikafish-uci",
    "input": {"fen": START_FEN, "depth": 10, "multipv": 3},
}
MOVE = re.compile(r"[a-i][0-9][a-i][0-9]\Z")

pytestmark = pytest.mark.skipif(
    not COMPONENT.is_file() or not EXTENSION.is_file(),
    reason="dist archives not built yet",
)


def sha256(data):
    return hashlib.sha256(data).hexdigest()


def verify_component(target):
    with zipfile.ZipFile(COMPONENT) as archive:
        archive.extractall(target)
    manifest = json.loads((target / "manifest.json").read_text(encoding="utf-8"))
    assert manifest["schemaVersion"] == 1
    assert manifest["id"] == "pikafish-uci"
    assert manifest["name"] == "Pikafish UCI"
    assert manifest["version"] == "1.0.0"
    assert (manifest["platform"], manifest["arch"], manifest["runtime"]) == (
        TARGET[0],
        TARGET[1],
        "python-stdio",
    )
    assert manifest["entry"] == "worker.py"
    expected_python = "runtime/python.exe" if TARGET[0] == "win32" else "runtime/bin/python3"
    assert manifest["python"] == expected_python
    assert manifest["models"] == [{"id": "pikafish-uci", "name": "Pikafish UCI"}]
    for name, expected in manifest["checksums"].items():
        assert sha256((target / name).read_bytes()) == expected, name
    engine_name = "engine/pikafish.exe" if TARGET[0] == "win32" else "engine/pikafish"
    for required in (
        engine_name,
        "engine/pikafish.nnue",
        "Copying.txt",
        "NNUE-License.md",
    ):
        assert required in manifest["checksums"], required

    python = target / manifest["python"]
    if os.name != "nt":
        os.chmod(python, 0o755)
        os.chmod(target / engine_name, 0o755)
    env = {
        key: value
        for key, value in os.environ.items()
        if not key.upper().startswith("PYTHON")
    }
    env["PYTHONNOUSERSITE"] = "1"
    probe = subprocess.run(
        [str(python), "-c", "import json,sys;print(json.dumps(sys.path))"],
        cwd=str(target),
        env=env,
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

    run = subprocess.run(
        [str(python), "-B", "-u", str(target / manifest["entry"])],
        input=json.dumps(REQUEST) + "\n",
        cwd=str(target),
        env=env,
        text=True,
        encoding="utf-8",
        capture_output=True,
        check=False,
        timeout=240,
    )
    assert run.returncode == 0, run.stderr
    lines = [line for line in run.stdout.splitlines() if line.strip()]
    assert len(lines) == 1, run.stdout
    response = json.loads(lines[0])
    assert response["id"] == 1 and "result" in response, response
    result = response["result"]
    assert MOVE.fullmatch(result["bestMove"]), result["bestMove"]
    assert len(result["lines"]) >= 1
    assert result["score"]["type"] in {"cp", "mate"}
    assert result["depth"] > 0
    return manifest, result, run.stderr


def verify_extension(component_bytes, manifest):
    data = EXTENSION.read_bytes()
    with zipfile.ZipFile(EXTENSION) as archive:
        names = set(archive.namelist())
        assert names == {"extension.json", "component.zip", "models/chessboard.onnx"}, names
        assert archive.read("component.zip") == component_bytes, (
            "nested component differs from dist archive"
        )
        extension = json.loads(archive.read("extension.json"))
        archive_model = archive.read("models/chessboard.onnx")
    assert extension["schemaVersion"] == 1
    assert extension["id"] == "pikafish"
    assert extension["name"] == "中国象棋辅助"
    assert extension["version"] == "1.0.0"
    assert extension["permissions"] == ["model.infer", "storage", "vision.read", "device.input"]
    assert extension["panels"] == [
        {
            "id": "board",
            "title": "中国象棋",
            "view": "pikafish.assistant.v1",
            "location": "right",
        }
    ]
    assert extension["commands"] == [
        {"id": "open-board", "title": "打开中国象棋辅助", "panel": "board"}
    ]
    assert extension["component"] == "component.zip"
    assert extension["modelComponent"] == "pikafish-uci"
    assert extension["checksums"] == {
        "component.zip": sha256(component_bytes),
        "models/chessboard.onnx": sha256(archive_model),
    }
    assert len(data) <= 128 * 1024**2
    return {
        "archive": str(EXTENSION),
        "bytes": len(data),
        "sha256": sha256(data),
        "id": extension["id"],
        "version": extension["version"],
        "name": extension["name"],
        "componentSha256": extension["checksums"]["component.zip"],
    }


def verify():
    component_bytes = COMPONENT.read_bytes()
    with tempfile.TemporaryDirectory(prefix="pikafish-smoke-") as folder:
        target = Path(folder) / "package"
        target.mkdir()
        manifest, result, stderr = verify_component(target)
    extension = verify_extension(component_bytes, manifest)
    return {
        "component": {
            "archive": str(COMPONENT),
            "bytes": len(component_bytes),
            "sha256": sha256(component_bytes),
            "files": len(manifest["checksums"]),
            "entry": manifest["entry"],
            "python": manifest["python"],
            "stderr": stderr,
            "request": REQUEST,
            "response": {"id": 1, "result": result},
        },
        "extension": extension,
    }


def test_packaged_component_runs_real_engine():
    report = verify()
    assert report["component"]["files"] > 500
    assert report["extension"]["id"] == "pikafish"


if __name__ == "__main__":
    print(json.dumps(verify(), ensure_ascii=False, indent=2))
