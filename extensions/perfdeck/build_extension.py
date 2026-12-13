"""Wrap the built collector component into an installable GamePilot extension ZIP."""

from __future__ import annotations

import argparse
import hashlib
import json
from pathlib import Path
from zipfile import ZIP_DEFLATED, ZipFile

ROOT = Path(__file__).resolve().parent
VERSION = "1.0.0"
COMPONENT_ID = "perfdeck-collector"
VIEW = "perfdeck.perf.v1"


def _arguments() -> argparse.Namespace:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--component", default="", help="component ZIP；缺省取 dist/ 下匹配当前平台的产物")
    parser.add_argument("--out", default=str(ROOT / "dist"))
    return parser.parse_args()


def _find_component(explicit: str) -> Path:
    if explicit:
        path = Path(explicit).resolve()
        if not path.is_file():
            raise SystemExit(f"component ZIP 不存在: {path}")
        return path
    candidates = sorted((ROOT / "dist").glob(f"{COMPONENT_ID}-{VERSION}-*.zip"))
    if not candidates:
        raise SystemExit("dist/ 下没有 component ZIP，请先运行 build_component.py")
    if len(candidates) > 1:
        raise SystemExit(f"找到多个 component ZIP，请用 --component 指定: {[p.name for p in candidates]}")
    return candidates[0]


def main() -> None:
    args = _arguments()
    component = _find_component(args.component)
    with ZipFile(component) as archive:
        nested = json.loads(archive.read("manifest.json"))
    if nested.get("id") != COMPONENT_ID:
        raise SystemExit(f"component id 不匹配: {nested.get('id')!r}")
    target = f"{nested['platform']}-{nested['arch']}"
    output = Path(args.out).resolve() / f"perfdeck-extension-{VERSION}-{target}.zip"
    manifest = {
        "schemaVersion": 1,
        "id": "perfdeck",
        "name": "PerfDeck 性能测试",
        "version": VERSION,
        "permissions": ["perf.read", "perf.control"],
        "panels": [{"id": "perf", "title": "性能测试", "view": VIEW, "location": "center"}],
        "commands": [{"id": "open-perf", "title": "打开性能测试", "panel": "perf"}],
        "component": "component.zip",
        "modelComponent": COMPONENT_ID,
        "checksums": {"component.zip": hashlib.sha256(component.read_bytes()).hexdigest()},
    }
    payload = {
        "extension.json": (json.dumps(manifest, ensure_ascii=False, indent=2) + "\n").encode("utf-8"),
        "component.zip": component.read_bytes(),
    }
    output.parent.mkdir(parents=True, exist_ok=True)
    with ZipFile(output, "w", compression=ZIP_DEFLATED, compresslevel=6) as archive:
        for name, data in payload.items():
            archive.writestr(name, data)
    print(
        json.dumps(
            {
                "archive": str(output),
                "bytes": output.stat().st_size,
                "sha256": hashlib.sha256(output.read_bytes()).hexdigest(),
                "version": VERSION,
                "permissions": manifest["permissions"],
                "component": str(component),
                "target": target,
            },
            ensure_ascii=False,
        )
    )


if __name__ == "__main__":
    main()
