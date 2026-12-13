"""Package the 中国象棋 extension ZIP with its nested model component."""

import argparse
import hashlib
import json
from pathlib import Path
from zipfile import ZIP_DEFLATED, ZipFile

ROOT = Path(__file__).resolve().parent
VERSION = "1.0.0"
COMPONENT = ROOT / "dist" / "pikafish-uci-1.0.0-win32-x86_64.zip"
#: 棋盘识别模型：引擎的 vision.chess 从扩展包的 models/chessboard.onnx 读取（不是组件里）。
MODEL = ROOT / "models" / "chessboard.onnx"
MODEL_PATH = "models/chessboard.onnx"
OUTPUT = ROOT / "dist" / f"pikafish-extension-{VERSION}.zip"
REPORT = ROOT / "dist" / "extension-build.json"


def _arguments():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--component", default=str(COMPONENT))
    parser.add_argument("--out", default=str(OUTPUT))
    return parser.parse_args()


def main() -> None:
    arguments = _arguments()
    component = Path(arguments.component).resolve()
    output = Path(arguments.out).resolve()
    if not component.is_file():
        raise SystemExit(f"component ZIP not found; build it first: {component}")
    if not MODEL.is_file():
        raise SystemExit(f"chessboard model not found: {MODEL}")
    model_bytes = MODEL.read_bytes()
    component_bytes = component.read_bytes()
    with ZipFile(component) as archive:
        nested = json.loads(archive.read("manifest.json"))
    if nested.get("id") != "pikafish-uci":
        raise SystemExit(f"unexpected nested component id: {nested.get('id')!r}")
    if nested.get("version") != "1.0.0":
        raise SystemExit(
            f"unexpected nested component version: {nested.get('version')!r}"
        )
    manifest = {
        "schemaVersion": 1,
        "id": "pikafish",
        "name": "中国象棋辅助",
        "version": VERSION,
        "permissions": ["model.infer", "storage", "vision.read", "device.input"],
        "panels": [
            {
                "id": "board",
                "title": "中国象棋",
                "view": "pikafish.assistant.v1",
                "location": "right",
            }
        ],
        "commands": [
            {"id": "open-board", "title": "打开中国象棋辅助", "panel": "board"}
        ],
        "component": "component.zip",
        "modelComponent": "pikafish-uci",
        "checksums": {
            "component.zip": hashlib.sha256(component_bytes).hexdigest(),
            MODEL_PATH: hashlib.sha256(model_bytes).hexdigest(),
        },
    }
    payload = {
        "extension.json": (
            json.dumps(manifest, ensure_ascii=False, indent=2) + "\n"
        ).encode("utf-8"),
        "component.zip": component_bytes,
        MODEL_PATH: model_bytes,
    }
    output.parent.mkdir(parents=True, exist_ok=True)
    with ZipFile(output, "w", compression=ZIP_DEFLATED, compresslevel=6) as archive:
        for name, data in payload.items():
            archive.writestr(name, data)
    report = {
        "archive": str(output),
        "bytes": output.stat().st_size,
        "sha256": hashlib.sha256(output.read_bytes()).hexdigest(),
        "files": list(payload),
        "version": VERSION,
        "permissions": manifest["permissions"],
        "component": str(component),
        "componentSha256": manifest["checksums"]["component.zip"],
        "componentBytes": len(component_bytes),
    }
    REPORT.write_text(
        json.dumps(report, ensure_ascii=False, indent=2) + "\n", encoding="utf-8"
    )
    print(json.dumps(report, ensure_ascii=False))


if __name__ == "__main__":
    main()
