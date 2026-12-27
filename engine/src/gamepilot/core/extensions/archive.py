"""Bounded, hash-verified extension package and manifest v2 validation.

扩展是可信的本地程序包：manifest 只描述身份、兼容性、入口和贡献点，
不再声明宿主 API 权限（运行时进程拥有完整 OS 权限，见 docs/plugin-system.md）。
"""

from __future__ import annotations

import hashlib
import json
import os
import platform
import re
import stat
import zipfile
from pathlib import Path
from typing import Any
from urllib.parse import urlparse

from .compat import parse_version, validate_requirement
from .signature import verify_signature

MAX_ZIP_BYTES = 128 * 1024**2
MAX_TOTAL_BYTES = 512 * 1024**2
MAX_FILES = 4096
MAX_MANIFEST_BYTES = 1024 * 1024

_REQUIRED = {
    "manifestVersion",
    "apiVersion",
    "id",
    "name",
    "version",
    "engines",
    "platforms",
    "runtime",
    "checksums",
}
_OPTIONAL = {
    "publisher",
    "description",
    "homepage",
    "contributes",
    "activationEvents",
    "signature",
}
_SUPPORTED_PLATFORMS = {"macos-arm64", "macos-x64", "windows-x64", "linux-x64"}
_RUNTIME_TYPES = {"python", "executable"}
_ID = re.compile(r"[a-z0-9][a-z0-9._-]{0,63}")
_VERSION = re.compile(r"[0-9]+\.[0-9]+\.[0-9]+")
_CHECKSUM = re.compile(r"[0-9a-f]{64}")


def current_platform() -> str:
    """Return the manifest platform tag for the machine running the engine."""
    machine = platform.machine().strip().lower()
    arch = "arm64" if machine in {"arm64", "aarch64"} else "x64"
    system = platform.system().strip().lower()
    if system == "darwin":
        return f"macos-{arch}"
    if system == "windows":
        return f"windows-{arch}"
    return "linux-x64"


def _pairs(pairs):
    result = {}
    for key, value in pairs:
        if key in result:
            raise ValueError("Duplicate JSON key")
        result[key] = value
    return result


def _title(value: Any) -> str:
    if not isinstance(value, str) or not value.strip() or len(value) > 128:
        raise ValueError("Invalid title/name")
    return value


def _identifier(value: Any) -> str:
    if not isinstance(value, str) or not _ID.fullmatch(value):
        raise ValueError("Invalid extension id")
    return value


def _path(value: Any) -> str:
    if not isinstance(value, str) or not value or len(value) > 512:
        raise ValueError("Invalid extension path")
    if value.startswith("/") or "\\" in value or "\x00" in value or ":" in value:
        raise ValueError("Invalid extension path")
    parts = value.split("/")
    if any(part in {"", ".", ".."} for part in parts):
        raise ValueError("Invalid extension path")
    return value


def _parse_runtime(runtime: Any) -> str:
    if not isinstance(runtime, dict):
        raise ValueError("Invalid extension runtime")
    if set(runtime) - {"type", "entry", "args"} or not {"type", "entry"} <= set(runtime):
        raise ValueError("Invalid extension runtime")
    kind = runtime["type"]
    if kind not in _RUNTIME_TYPES:
        raise ValueError("Unsupported extension runtime")
    entry = _path(runtime["entry"])
    if kind == "python" and not entry.lower().endswith(".py"):
        raise ValueError("Python runtime entry must be a .py file")
    args = runtime.get("args", [])
    if (
        not isinstance(args, list)
        or len(args) > 64
        or any(not isinstance(item, str) or len(item) > 1024 for item in args)
    ):
        raise ValueError("Invalid extension runtime args")
    return entry


def _parse_commands(commands: Any) -> None:
    if not isinstance(commands, list) or not commands or len(commands) > 128:
        raise ValueError("Invalid extension commands")
    ids = set()
    for command in commands:
        if not isinstance(command, dict) or set(command) != {"id", "title"}:
            raise ValueError("Invalid command descriptor")
        ident = _identifier(command["id"])
        if ident in ids:
            raise ValueError("Duplicate command id")
        ids.add(ident)
        _title(command["title"])


def _parse_views(views: Any) -> set[str]:
    if not isinstance(views, list) or not views or len(views) > 64:
        raise ValueError("Invalid extension views")
    ids = set()
    entries = set()
    for view in views:
        if not isinstance(view, dict) or not {"id", "title"} <= set(view) or set(view) - {"id", "title", "kind", "entry"}:
            raise ValueError("Invalid view descriptor")
        ident = _identifier(view["id"])
        if ident in ids:
            raise ValueError("Duplicate view id")
        ids.add(ident)
        _title(view["title"])
        kind = view.get("kind", "declarative")
        if kind not in {"declarative", "web"}:
            raise ValueError("Invalid view kind")
        if kind == "web":
            entry = _path(view.get("entry"))
            if not entry.lower().endswith(".html") or entry in entries:
                raise ValueError("Invalid web view entry")
            entries.add(entry)
        elif "entry" in view:
            raise ValueError("Declarative view cannot declare an entry")
    return entries


def _parse_contributes(contributes: Any) -> set[str]:
    if not isinstance(contributes, dict) or not contributes:
        raise ValueError("Invalid extension contributes")
    if contributes.keys() - {"commands", "views"}:
        raise ValueError("Invalid extension contributes")
    if "commands" in contributes:
        _parse_commands(contributes["commands"])
    return _parse_views(contributes["views"]) if "views" in contributes else set()


def _parse_activation_events(events: Any) -> None:
    if not isinstance(events, list) or len(events) > 32:
        raise ValueError("Invalid activation events")
    if any(not isinstance(event, str) or event != "onStartup" for event in events):
        raise ValueError("Invalid activation events")


def parse_manifest(data: bytes) -> dict[str, Any]:
    if len(data) > MAX_MANIFEST_BYTES:
        raise ValueError("Extension manifest too large")
    manifest = json.loads(data.decode("utf-8"), object_pairs_hook=_pairs)
    if not isinstance(manifest, dict):
        raise ValueError("Invalid extension manifest fields")
    if set(manifest) - _OPTIONAL - _REQUIRED or not manifest.keys() >= _REQUIRED:
        raise ValueError("Invalid extension manifest fields")
    if type(manifest["manifestVersion"]) is not int or manifest["manifestVersion"] != 2:
        raise ValueError("Unsupported extension manifest version")
    if type(manifest["apiVersion"]) is not int or manifest["apiVersion"] != 1:
        raise ValueError("Unsupported extension API version")
    _identifier(manifest["id"])
    _title(manifest["name"])
    version = manifest["version"]
    if not isinstance(version, str) or not _VERSION.fullmatch(version):
        raise ValueError("Invalid extension version")
    parse_version(version)

    engines = manifest["engines"]
    if not isinstance(engines, dict) or set(engines) != {"gamepilot"}:
        raise ValueError("Invalid extension engines")
    requirement = engines["gamepilot"]
    if not isinstance(requirement, str) or not requirement.strip():
        raise ValueError("Invalid extension engines")
    try:
        validate_requirement(requirement)
    except ValueError as exc:
        raise ValueError("Invalid extension engines") from exc

    platforms = manifest["platforms"]
    if (
        not isinstance(platforms, list)
        or not platforms
        or any(not isinstance(item, str) or item not in _SUPPORTED_PLATFORMS for item in platforms)
        or len(set(platforms)) != len(platforms)
    ):
        raise ValueError("Invalid extension platforms")

    entry = _parse_runtime(manifest["runtime"])
    view_entries = _parse_contributes(manifest["contributes"]) if "contributes" in manifest else set()
    if "activationEvents" in manifest:
        _parse_activation_events(manifest["activationEvents"])

    for key, limit in (("publisher", 128), ("description", 500)):
        if key in manifest:
            value = manifest[key]
            if not isinstance(value, str) or len(value) > limit:
                raise ValueError(f"Invalid extension {key}")
    if "homepage" in manifest:
        homepage = manifest["homepage"]
        if not isinstance(homepage, str) or not homepage or len(homepage) > 2048:
            raise ValueError("Invalid extension homepage")
        parsed = urlparse(homepage)
        if parsed.scheme != "https" or not parsed.netloc:
            raise ValueError("Invalid extension homepage")
    if "signature" in manifest and (
        not isinstance(manifest["signature"], str)
        or not manifest["signature"].strip()
        or len(manifest["signature"]) > 4096
    ):
        raise ValueError("Invalid extension signature")

    checksums = manifest["checksums"]
    if not isinstance(checksums, dict):
        raise ValueError("Missing extension checksums")
    for path, digest in checksums.items():
        _path(path)
        if path == "extension.json" or not isinstance(digest, str) or not _CHECKSUM.fullmatch(digest):
            raise ValueError("Invalid extension checksum")
    if not {entry} | view_entries <= set(checksums):
        raise ValueError("Unhashed extension entry")
    return manifest


def extract(source: Path, staging: Path) -> dict[str, Any]:
    if source.stat().st_size > MAX_ZIP_BYTES:
        raise ValueError("Extension ZIP too large")
    with zipfile.ZipFile(source) as archive:
        entries = archive.infolist()
        if len(entries) > MAX_FILES:
            raise ValueError("Too many extension entries")
        files = {}
        seen = set()
        total = 0
        for entry in entries:
            name = _path(entry.filename.rstrip("/") if entry.is_dir() else entry.filename)
            folded = name.casefold()
            if folded in seen:
                raise ValueError("Duplicate extension path")
            seen.add(folded)
            kind = stat.S_IFMT(entry.external_attr >> 16)
            if kind not in (0, stat.S_IFREG, stat.S_IFDIR) or (kind and (kind == stat.S_IFDIR) != entry.is_dir()):
                raise ValueError("Extension links/special files forbidden")
            if entry.flag_bits & 1:
                raise ValueError("Encrypted extension forbidden")
            total += entry.file_size
            if total > MAX_TOTAL_BYTES:
                raise ValueError("Extension contents too large")
            if not entry.is_dir():
                files[name] = entry
        if "extension.json" not in files or files["extension.json"].file_size > MAX_MANIFEST_BYTES:
            raise ValueError("Missing/oversized extension manifest")
        manifest = parse_manifest(archive.read(files["extension.json"]))
        verify_signature(manifest)
        if set(files) - {"extension.json"} != set(manifest["checksums"]):
            raise ValueError("Checksums must cover all extension files")
        folded_files = {name.casefold() for name in files}
        for name in seen:
            parts = name.split("/")
            if any("/".join(parts[:i]) in folded_files for i in range(1, len(parts))):
                raise ValueError("Extension file/directory conflict")
        for name, entry in files.items():
            target = staging / name
            target.parent.mkdir(parents=True, exist_ok=True)
            digest = hashlib.sha256()
            size = 0
            with archive.open(entry) as src, target.open("xb") as dst:
                while chunk := src.read(1024 * 1024):
                    size += len(chunk)
                    if size > entry.file_size:
                        raise ValueError("Extension size mismatch")
                    digest.update(chunk)
                    dst.write(chunk)
            if size != entry.file_size or (
                name != "extension.json" and digest.hexdigest() != manifest["checksums"][name]
            ):
                raise ValueError("Extension checksum/size mismatch")
    if manifest["runtime"]["type"] == "executable" and os.name != "nt":
        entry_path = staging / manifest["runtime"]["entry"]
        entry_path.chmod(entry_path.stat().st_mode | stat.S_IXUSR | stat.S_IXGRP | stat.S_IXOTH)
    return manifest
