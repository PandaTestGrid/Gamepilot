"""Strict validation and bounded extraction of trusted-code model ZIP packages."""

from __future__ import annotations

import hashlib
import json
import os
import re
import stat
import zipfile
from pathlib import Path
from typing import Any

MAX_FILES = 100_000
MAX_TOTAL_BYTES = 16 * 1024**3
MAX_FILE_BYTES = 8 * 1024**3
MAX_MANIFEST_BYTES = 1024 * 1024
_TOKEN = re.compile(r"[A-Za-z0-9][A-Za-z0-9._-]{0,127}\Z")
_FIELDS = {
    "schemaVersion",
    "id",
    "name",
    "version",
    "platform",
    "arch",
    "runtime",
    "entry",
    "python",
    "models",
    "checksums",
}
#: platform/arch/runtime 三元组是组件包与宿主之间的硬契约。
#: Windows 组件用内嵌 python.exe；macOS 组件用 runtime/bin/python3。
_RUNTIMES = {
    ("win32", "x86_64", "python-stdio"),
    ("darwin", "arm64", "python-stdio"),
}
_MACHO_MAGIC = {
    b"\xcf\xfa\xed\xfe",  # 64-bit little-endian
    b"\xce\xfa\xed\xfe",  # 32-bit little-endian
    b"\xca\xfe\xba\xbe",  # fat binary (big-endian)
    b"\xbe\xba\xfe\xca",  # fat binary (little-endian)
}


def token(value: Any) -> str:
    if not isinstance(value, str) or not _TOKEN.fullmatch(value) or value in {".", ".."}:
        raise ValueError("Invalid component id/version")
    if value.split(".")[0].upper() in {
        "CON",
        "PRN",
        "AUX",
        "NUL",
        *(f"COM{i}" for i in range(10)),
        *(f"LPT{i}" for i in range(10)),
    }:
        raise ValueError("Reserved Windows path")
    if value.endswith("."):
        raise ValueError("Invalid Windows path")
    return value


def component_id(value: Any) -> str:
    token(value)
    if not re.fullmatch(r"[a-z0-9][a-z0-9._-]{0,99}", value):
        raise ValueError("Component/model id must be lowercase and at most 100 characters")
    return value


def relative_path(value: Any) -> str:
    if not isinstance(value, str) or not value or "\\" in value or ":" in value or value.startswith("/"):
        raise ValueError("Unsafe package path")
    for part in value.split("/"):
        if part in {"", ".", ".."} or part.endswith((".", " ")) or any(ord(c) < 32 for c in part):
            raise ValueError("Unsafe package path")
        if any(c in part for c in '<>"|?*'):
            raise ValueError("Unsafe Windows path")
        token_part = part.split(".")[0].upper()
        if token_part in {"CON", "PRN", "AUX", "NUL", *(f"COM{i}" for i in range(10)), *(f"LPT{i}" for i in range(10))}:
            raise ValueError("Reserved Windows path")
    return value


def _pairs(pairs: list[tuple[str, Any]]) -> dict[str, Any]:
    result: dict[str, Any] = {}
    for key, value in pairs:
        if key in result:
            raise ValueError("Duplicate JSON key")
        result[key] = value
    return result


def parse_manifest(data: bytes) -> dict[str, Any]:
    if len(data) > MAX_MANIFEST_BYTES:
        raise ValueError("Manifest too large")
    value = json.loads(data.decode("utf-8"), object_pairs_hook=_pairs)
    if not isinstance(value, dict) or set(value) != _FIELDS:
        raise ValueError("Invalid manifest fields")
    if type(value["schemaVersion"]) is not int or value["schemaVersion"] != 1:
        raise ValueError("Unsupported manifest schema")
    component_id(value["id"])
    token(value["version"])
    if value["version"].casefold() == "current.json":
        raise ValueError("Reserved component version")
    if not isinstance(value["name"], str) or not value["name"].strip() or len(value["name"]) > 256:
        raise ValueError("Invalid component name")
    if (value["platform"], value["arch"], value["runtime"]) not in _RUNTIMES:
        raise ValueError("Unsupported component runtime")
    for field in ("entry", "python"):
        relative_path(value[field])
    models = value["models"]
    if not isinstance(models, list) or not models:
        raise ValueError("models must be a non-empty list of descriptors")
    model_ids: set[str] = set()
    for model in models:
        if not isinstance(model, dict) or set(model) != {"id", "name"}:
            raise ValueError("Invalid model descriptor")
        model_id = component_id(model["id"])
        if model_id.casefold() in model_ids:
            raise ValueError("Duplicate model id")
        model_ids.add(model_id.casefold())
        if not isinstance(model["name"], str) or not model["name"].strip() or len(model["name"]) > 256:
            raise ValueError("Invalid model name")
    checksums = value["checksums"]
    if not isinstance(checksums, dict) or not checksums:
        raise ValueError("Missing package checksums")
    for path, digest in checksums.items():
        relative_path(path)
        if path == "manifest.json" or not isinstance(digest, str) or not re.fullmatch(r"[0-9a-f]{64}", digest):
            raise ValueError("Invalid package checksum")
    if any(value[field] not in checksums for field in ("entry", "python")):
        raise ValueError("Runtime files must have checksums")
    return value


def _make_executable(path: Path) -> None:
    path.chmod(path.stat().st_mode | stat.S_IXUSR | stat.S_IXGRP | stat.S_IXOTH)


def _is_macho(path: Path) -> bool:
    try:
        with path.open("rb") as handle:
            return handle.read(4) in _MACHO_MAGIC
    except OSError:
        return False


def _restore_executable_bits(manifest: dict[str, Any], staging: Path) -> None:
    """ZIP 不保留 POSIX 可执行位；macOS 上解释器和引擎必须是 +x。"""
    if os.name == "nt":
        return
    python = staging / manifest["python"]
    if python.is_file():
        _make_executable(python)
    for path in staging.rglob("*"):
        if path.is_file() and _is_macho(path):
            _make_executable(path)


def extract(source: Path, staging: Path) -> dict[str, Any]:
    """Extract only after all archive metadata passes validation; hash while streaming."""
    with zipfile.ZipFile(source) as archive:
        entries = archive.infolist()
        if len(entries) > MAX_FILES:
            raise ValueError("Too many package entries")
        seen: set[str] = set()
        files: dict[str, zipfile.ZipInfo] = {}
        total = 0
        for entry in entries:
            name = relative_path(entry.filename[:-1] if entry.is_dir() else entry.filename)
            folded = name.casefold()
            if folded in seen:
                raise ValueError("Duplicate package path")
            seen.add(folded)
            mode = entry.external_attr >> 16
            kind = stat.S_IFMT(mode)
            if kind not in (0, stat.S_IFREG, stat.S_IFDIR) or ((kind == stat.S_IFDIR) != entry.is_dir() and kind != 0):
                raise ValueError("Package links/special files forbidden")
            if entry.flag_bits & 1:
                raise ValueError("Encrypted package forbidden")
            if entry.file_size > MAX_FILE_BYTES or entry.file_size < 0:
                raise ValueError("Package file too large")
            total += entry.file_size
            if total > MAX_TOTAL_BYTES:
                raise ValueError("Package too large")
            if not entry.is_dir():
                files[name] = entry
        if "manifest.json" not in files or files["manifest.json"].file_size > MAX_MANIFEST_BYTES:
            raise ValueError("Missing or oversized manifest")
        manifest = parse_manifest(archive.read(files["manifest.json"]))
        if set(files) - {"manifest.json"} != set(manifest["checksums"]):
            raise ValueError("Checksums must cover all regular package files")
        # Detect file/directory conflicts before creating anything.
        folded_files = {name.casefold() for name in files}
        for name in seen:
            parts = name.split("/")
            if any("/".join(parts[:i]) in folded_files for i in range(1, len(parts))):
                raise ValueError("Package file/directory conflict")
        for name, entry in files.items():
            target = staging / name
            target.parent.mkdir(parents=True, exist_ok=True)
            digest = hashlib.sha256()
            written = 0
            with archive.open(entry) as src, target.open("xb") as dst:
                while chunk := src.read(1024 * 1024):
                    written += len(chunk)
                    if written > entry.file_size:
                        raise ValueError("Archive size mismatch")
                    digest.update(chunk)
                    dst.write(chunk)
            if written != entry.file_size:
                raise ValueError("Archive size mismatch")
            if name != "manifest.json" and digest.hexdigest() != manifest["checksums"][name]:
                raise ValueError(f"Checksum mismatch: {name}")
    _restore_executable_bits(manifest, staging)
    return manifest
