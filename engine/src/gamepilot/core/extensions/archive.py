"""Bounded, hash-verified extension archive and manifest validation."""

from __future__ import annotations

import hashlib
import json
import platform
import re
import stat
import zipfile
from pathlib import Path
from typing import Any

from ..model_components.archive import component_id, relative_path, token
from .compat import validate_requirement
from .signature import verify_signature
from .views import HOST_PANEL_VIEWS

MAX_ZIP_BYTES = 128 * 1024**2
MAX_TOTAL_BYTES = 512 * 1024**2
MAX_FILES = 4096
MAX_MANIFEST_BYTES = 1024 * 1024
MAX_PANEL_HTML_BYTES = 4 * 1024**2
_REQUIRED = {"schemaVersion", "id", "name", "version", "permissions", "panels", "commands", "checksums"}
_V1_FIELDS = _REQUIRED | {"component", "modelComponent"}
_V2_OPTIONAL = {"apiVersion", "engines", "platforms", "publisher", "description", "homepage", "signature", "activationEvents"}
_SUPPORTED_PLATFORMS = {"macos-arm64", "macos-x64", "windows-arm64", "windows-x64", "linux-x64"}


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


def _title(value):
    if not isinstance(value, str) or not value.strip() or len(value) > 256:
        raise ValueError("Invalid title/name")


def _parse_panels(panels: Any, schema: int) -> set[str]:
    if not isinstance(panels, list) or not panels or len(panels) > 32:
        raise ValueError("Invalid extension panels")
    panel_ids = set()
    for panel in panels:
        if not isinstance(panel, dict):
            raise ValueError("Invalid panel descriptor")
        if schema == 1:
            if "entry" in panel or panel.get("renderer") == "webview":
                raise ValueError("Invalid panel descriptor: Legacy webview panels are unsupported")
            if set(panel) != {"id", "title", "view", "location"}:
                raise ValueError("Invalid panel descriptor")
            if panel["view"] not in HOST_PANEL_VIEWS:
                raise ValueError("Unknown host panel view")
            ident = component_id(panel["id"])
        else:
            renderer = panel.get("renderer")
            if renderer == "host":
                if set(panel) != {"id", "title", "renderer", "view", "location"}:
                    raise ValueError("Invalid panel descriptor")
                if panel["view"] not in HOST_PANEL_VIEWS:
                    raise ValueError("Unknown host panel view")
                ident = component_id(panel["id"])
            elif renderer == "web":
                if set(panel) != {"id", "title", "renderer", "entry", "location"}:
                    raise ValueError("Invalid panel descriptor")
                entry = relative_path(panel["entry"])
                if not entry.lower().endswith(".html"):
                    raise ValueError("Web panel entry must be HTML")
                ident = component_id(panel["id"])
            else:
                raise ValueError("Invalid panel renderer")
        if ident in panel_ids:
            raise ValueError("Duplicate panel id")
        panel_ids.add(ident)
        _title(panel["title"])
        if not isinstance(panel["location"], str) or panel["location"] not in {
            "left",
            "right",
            "center",
            "bottom",
            "window",
        }:
            raise ValueError("Invalid panel entry/location")
    return panel_ids


def _parse_commands(commands: Any, panel_ids: set[str]) -> None:
    if not isinstance(commands, list) or len(commands) > 128:
        raise ValueError("Invalid extension commands")
    command_ids = set()
    for command in commands:
        if not isinstance(command, dict) or set(command) != {"id", "title", "panel"}:
            raise ValueError("Invalid command descriptor")
        ident = component_id(command["id"])
        if ident in command_ids or not isinstance(command["panel"], str) or command["panel"] not in panel_ids:
            raise ValueError("Duplicate command or unknown panel")
        command_ids.add(ident)
        _title(command["title"])


def _parse_v2_metadata(manifest: dict[str, Any]) -> None:
    api_version = manifest["apiVersion"]
    if type(api_version) is not int or api_version != 1:
        raise ValueError("Unsupported extension API version")
    if "publisher" in manifest:
        _title(manifest["publisher"])
    for key in ("description", "homepage"):
        if key in manifest and (
            not isinstance(manifest[key], str) or not manifest[key].strip() or len(manifest[key]) > 2048
        ):
            raise ValueError("Invalid extension metadata")
    if "signature" in manifest and (
        not isinstance(manifest["signature"], str)
        or not manifest["signature"].strip()
        or len(manifest["signature"]) > 4096
    ):
        raise ValueError("Invalid extension signature")
    engines = manifest.get("engines")
    if engines is not None:
        if not isinstance(engines, dict) or set(engines) != {"gamepilot"}:
            raise ValueError("Invalid extension engines")
        if not isinstance(engines["gamepilot"], str) or not engines["gamepilot"].strip():
            raise ValueError("Invalid extension engines")
        try:
            validate_requirement(engines["gamepilot"])
        except ValueError as exc:
            raise ValueError("Invalid extension engines") from exc
    platforms = manifest.get("platforms")
    if platforms is not None and (
        not isinstance(platforms, list)
        or not platforms
        or any(not isinstance(item, str) or item not in _SUPPORTED_PLATFORMS for item in platforms)
        or len(set(platforms)) != len(platforms)
    ):
        raise ValueError("Invalid extension platforms")
    events = manifest.get("activationEvents")
    if events is not None and (
        not isinstance(events, list)
        or len(events) > 32
        or any(not isinstance(item, str) or not item.strip() or len(item) > 128 for item in events)
    ):
        raise ValueError("Invalid activation events")


def parse_manifest(data: bytes) -> dict[str, Any]:
    if len(data) > MAX_MANIFEST_BYTES:
        raise ValueError("Extension manifest too large")
    manifest = json.loads(data.decode("utf-8"), object_pairs_hook=_pairs)
    if not isinstance(manifest, dict):
        raise ValueError("Invalid extension manifest fields")
    schema = manifest.get("schemaVersion")
    if type(schema) is not int or schema not in {1, 2}:
        raise ValueError("Unsupported extension schema")
    allowed = _V1_FIELDS if schema == 1 else _V1_FIELDS | _V2_OPTIONAL
    if not manifest.keys() >= _REQUIRED or manifest.keys() - allowed:
        raise ValueError("Invalid extension manifest fields")
    if schema == 2 and "apiVersion" not in manifest:
        raise ValueError("Invalid extension manifest fields")
    component_id(manifest["id"])
    token(manifest["version"])
    if manifest["version"].casefold() in {"current.json", "config.json"}:
        raise ValueError("Reserved extension version")
    _title(manifest["name"])
    permissions = manifest["permissions"]
    if (
        not isinstance(permissions, list)
        or any(
            not isinstance(p, str)
            or p not in {"model.infer", "storage", "vision.read", "device.input", "perf.read", "perf.control"}
            for p in permissions
        )
        or len(set(permissions)) != len(permissions)
    ):
        raise ValueError("Invalid extension permissions")
    panel_ids = _parse_panels(manifest["panels"], schema)
    _parse_commands(manifest["commands"], panel_ids)
    if "modelComponent" in manifest:
        component_id(manifest["modelComponent"])
        # 组件不等于模型：性能采集组件用 perf.control 绑定，模型推理仍要 model.infer。
        if not ({"model.infer", "perf.control"} & set(permissions)):
            raise ValueError("Nested component requires model.infer or perf.control permission")
    if "component" in manifest:
        relative_path(manifest["component"])
        if "modelComponent" not in manifest or not manifest["component"].lower().endswith(".zip"):
            raise ValueError("Nested component requires modelComponent and ZIP path")
    if schema == 2:
        _parse_v2_metadata(manifest)
    checksums = manifest["checksums"]
    if not isinstance(checksums, dict) or not checksums:
        raise ValueError("Missing extension checksums")
    for path, digest in checksums.items():
        relative_path(path)
        if path == "extension.json" or not isinstance(digest, str) or not re.fullmatch(r"[0-9a-f]{64}", digest):
            raise ValueError("Invalid extension checksum")
    if any(panel["entry"] not in checksums for panel in manifest["panels"] if "entry" in panel) or (
        "component" in manifest and manifest["component"] not in checksums
    ):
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
            name = relative_path(entry.filename.rstrip("/") if entry.is_dir() else entry.filename)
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
    return manifest
