"""Package the 斗地主辅助 extension ZIP (1.5.0) around the already built DouZero model component.

The model component (douzero-int8, ~44 MB: Python runtime + onnxruntime + weights) is reused
byte for byte from the installed 1.4.0 extension or from --component; only the manifest changes:
version 1.5.0 and the extra `device.input` permission that auto-play needs.
"""

import argparse
import hashlib
import json
import os
from pathlib import Path
from zipfile import ZIP_DEFLATED, ZipFile

ROOT = Path(__file__).resolve().parent
VERSION = "1.5.0"
COMPONENT_ID = "douzero-int8"
INSTALLED = (
    Path(os.environ.get("APPDATA", "")) / "gamepilot" / "extensions" / "douzero" / "1.4.0" / "component.zip"
)
OUTPUT = ROOT / "dist" / f"douzero-extension-{VERSION}.zip"
REPORT = ROOT / "dist" / "extension-build.json"


def _arguments():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--component", default=str(INSTALLED))
    parser.add_argument("--out", default=str(OUTPUT))
    return parser.parse_args()


def main() -> None:
    arguments = _arguments()
    component = Path(arguments.component).resolve()
    output = Path(arguments.out).resolve()
    if not component.is_file():
        raise SystemExit(f"component ZIP not found: {component}")
    component_bytes = component.read_bytes()
    with ZipFile(component) as archive:
        nested = json.loads(archive.read("manifest.json"))
    if nested.get("id") != COMPONENT_ID:
        raise SystemExit(f"unexpected nested component id: {nested.get('id')!r}")
    manifest = {
        "schemaVersion": 1,
        "id": "douzero",
        "name": "斗地主辅助",
        "version": VERSION,
        "permissions": ["model.infer", "storage", "vision.read", "device.input"],
        "panels": [
            {
                "id": "table",
                "title": "斗地主",
                "view": "douzero.assistant.v1",
                "location": "right",
            }
        ],
        "commands": [{"id": "open-table", "title": "打开斗地主辅助", "panel": "table"}],
        "component": "component.zip",
        "modelComponent": COMPONENT_ID,
        "checksums": {"component.zip": hashlib.sha256(component_bytes).hexdigest()},
    }
    payload = {
        "extension.json": (json.dumps(manifest, ensure_ascii=False, indent=2) + "\n").encode("utf-8"),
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
    REPORT.write_text(json.dumps(report, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    print(json.dumps(report, ensure_ascii=False))


if __name__ == "__main__":
    main()
