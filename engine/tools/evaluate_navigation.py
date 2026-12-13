"""Evaluate only the PNG frames explicitly named by a JSON replay manifest.

Run: uv run python tools/evaluate_navigation.py manifest.json --output report.json
Manifest: {profile:{...}, cases:[{id,group,image:"frame.png",expected:{...}}],
           holdoutGroups:[], algorithm:"label", settings:{...}}
Paths are relative to the manifest directory; traversal, symlinks escaping that
root, absolute paths and non-PNG files are rejected. No discovery or downloads.
"""
from __future__ import annotations

import argparse
import base64
import hashlib
import json
from pathlib import Path, PureWindowsPath
from typing import Any

from gamepilot.nav.perception_evaluation import MAX_CASES, MAX_TOTAL_PIXELS, evaluate
from gamepilot.nav.perception_model import MAX_PNG_BYTES, PNG_PREFIX, decode_png

MAX_MANIFEST_BYTES = 32 * 1024 * 1024


def run_manifest(manifest_path: Path) -> dict[str, Any]:
    manifest_path = manifest_path.resolve(strict=True)
    root = manifest_path.parent
    if manifest_path.stat().st_size > MAX_MANIFEST_BYTES:
        raise ValueError("manifest: byte budget exceeded")
    document = json.loads(manifest_path.read_text(encoding="utf-8"))
    if not isinstance(document, dict) or not isinstance(document.get("cases"), list):
        raise ValueError("manifest: profile and cases required")
    if len(document["cases"]) > MAX_CASES:
        raise ValueError("manifest: case count budget exceeded")
    cases, evidence = [], []
    total_pixels = 0
    for case in document["cases"]:
        if not isinstance(case, dict) or not isinstance(case.get("image"), str):
            raise ValueError("case.image: expected relative PNG path")
        raw = Path(case["image"])
        windows_path = PureWindowsPath(case["image"])
        if (raw.is_absolute() or raw.drive or windows_path.drive or windows_path.root
                or ".." in raw.parts or ".." in windows_path.parts or raw.suffix.lower() != ".png"):
            raise ValueError("case.image: expected relative PNG path inside manifest root")
        path = (root / raw).resolve(strict=True)
        if not path.is_relative_to(root) or not path.is_file():
            raise ValueError("case.image: path escapes manifest root")
        if path.stat().st_size > MAX_PNG_BYTES:
            raise ValueError("case.image: PNG byte budget exceeded")
        data = path.read_bytes()
        image = decode_png(PNG_PREFIX + base64.b64encode(data).decode("ascii"))
        total_pixels += image.shape[0] * image.shape[1]
        if total_pixels > MAX_TOTAL_PIXELS:
            raise ValueError("manifest: aggregate pixel budget exceeded")
        cases.append({**case, "image": image})
        evidence.append({"id": case.get("id"), "image": raw.as_posix(),
                         "sha256": hashlib.sha256(data).hexdigest(),
                         "width": image.shape[1], "height": image.shape[0]})
    from gamepilot.nav import fixed_arrow_matcher

    report = evaluate(cases, document.get("profile"), observer=fixed_arrow_matcher.observe,
                      holdout_groups=document.get("holdoutGroups", []),
                      algorithm=document.get("algorithm", "fixed_arrow_matcher.observe"),
                      settings=document.get("settings"),
                      distance_gate=document.get("distanceGatePixels", 8),
                      angle_tolerance=document.get("angleToleranceDegrees", 15),
                      reverse_tolerance=document.get("reverseToleranceDegrees", 20))
    report["evidence"] = {"manifestSha256": hashlib.sha256(manifest_path.read_bytes()).hexdigest(),
                          "frames": evidence}
    return report


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("manifest", type=Path)
    parser.add_argument("--output", type=Path, required=True)
    args = parser.parse_args(argv)
    try:
        if args.output.resolve() == args.manifest.resolve():
            raise ValueError("output must not overwrite manifest")
        report = run_manifest(args.manifest)
        # Never overwrite an input frame or an existing unrelated report silently.
        with args.output.open("x", encoding="utf-8") as handle:
            json.dump(report, handle, ensure_ascii=False, allow_nan=False, indent=2)
            handle.write("\n")
    except (OSError, ValueError, TypeError) as error:
        parser.exit(2, f"evaluation failed: {error}\n")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
