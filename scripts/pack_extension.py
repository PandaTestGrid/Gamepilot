#!/usr/bin/env python3
"""Pack a GamePilot extension directory into a validated ZIP and update checksums.

Usage: python scripts/pack_extension.py extensions/hello [--out out.zip]
"""

from __future__ import annotations

import argparse
import hashlib
import json
import zipfile
from pathlib import Path

IGNORED_DIRS = {"dist", "__pycache__", ".pytest_cache", ".ruff_cache", ".mypy_cache", "tests", "vendor"}


def _files(package: Path) -> list[Path]:
    result = []
    for path in sorted(package.rglob("*")):
        if not path.is_file():
            continue
        relative = path.relative_to(package)
        if relative.parts[0] in IGNORED_DIRS or "__pycache__" in relative.parts:
            continue
        if relative.as_posix() == "extension.json":
            continue
        result.append(path)
    return result


def pack(package: Path, output: Path | None = None) -> Path:
    package = package.resolve()
    manifest_path = package / "extension.json"
    manifest = json.loads(manifest_path.read_text(encoding="utf-8"))
    files = _files(package)
    manifest["checksums"] = {
        path.relative_to(package).as_posix(): hashlib.sha256(path.read_bytes()).hexdigest() for path in files
    }
    manifest_path.write_text(json.dumps(manifest, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    target = output or package / "dist" / f"{manifest['id']}-{manifest['version']}.zip"
    target.parent.mkdir(parents=True, exist_ok=True)
    with zipfile.ZipFile(target, "w", compression=zipfile.ZIP_DEFLATED) as archive:
        archive.write(manifest_path, "extension.json")
        for path in files:
            archive.write(path, path.relative_to(package).as_posix())
    return target


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("package", type=Path)
    parser.add_argument("--out", type=Path)
    args = parser.parse_args()
    target = pack(args.package, args.out)
    print(target)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
