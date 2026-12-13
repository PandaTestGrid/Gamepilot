"""Package the 五子棋辅助 extension ZIP with its nested model component."""

import argparse
import hashlib
import json
from pathlib import Path
from zipfile import ZIP_DEFLATED, ZipFile

ROOT = Path(__file__).resolve().parent
VERSION = "1.0.0"
COMPONENT_ID = "rapfi-gomoku"
COMPONENT = ROOT / "dist" / f"{COMPONENT_ID}-{VERSION}-win32-x86_64.zip"
OUTPUT = ROOT / "dist" / f"gomoku-extension-{VERSION}.zip"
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
    component_bytes = component.read_bytes()
    with ZipFile(component) as archive:
        nested = json.loads(archive.read("manifest.json"))
    if nested.get("id") != COMPONENT_ID:
        raise SystemExit(f"unexpected nested component id: {nested.get('id')!r}")
    if nested.get("version") != VERSION:
        raise SystemExit(
            f"unexpected nested component version: {nested.get('version')!r}"
        )
    manifest = {
        "schemaVersion": 1,
        "id": "gomoku",
        "name": "五子棋辅助",
        "version": VERSION,
        "permissions": ["model.infer", "storage", "vision.read", "device.input"],
        "panels": [
            {
                "id": "board",
                "title": "五子棋",
                "view": "gomoku.assistant.v1",
                "location": "right",
            }
        ],
        "commands": [{"id": "open-board", "title": "打开五子棋辅助", "panel": "board"}],
        "component": "component.zip",
        "modelComponent": COMPONENT_ID,
        "checksums": {"component.zip": hashlib.sha256(component_bytes).hexdigest()},
    }
    payload = {
        "extension.json": (
            json.dumps(manifest, ensure_ascii=False, indent=2) + "\n"
        ).encode("utf-8"),
        "component.zip": component_bytes,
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
