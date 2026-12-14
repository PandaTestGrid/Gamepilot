"""Official extension registry index and bounded package downloads."""

from __future__ import annotations

import hashlib
import json
import os
import re
import shutil
import tempfile
import urllib.error
import urllib.parse
import urllib.request
from collections.abc import Callable
from pathlib import Path
from typing import Any

from ..model_components.archive import component_id, token
from . import EXTENSIONS
from .archive import _SUPPORTED_PLATFORMS, MAX_ZIP_BYTES, current_platform

OFFICIAL_REGISTRY_URL = (
    "https://raw.githubusercontent.com/PandaTestGrid/gamepilot-extensions/refs/heads/main/registry/index.json"
)
MAX_INDEX_BYTES = 1024 * 1024
_ALLOWED_HOSTS = {
    "github.com",
    "objects.githubusercontent.com",
    "release-assets.githubusercontent.com",
    "raw.githubusercontent.com",
    "codeload.github.com",
}
_TIMEOUT_SECONDS = 30
_LOCAL_HOSTS = {"127.0.0.1", "localhost", "::1"}
_HEADERS = {"User-Agent": "GamePilot/0.1 extension-registry"}


def _dev_mode() -> bool:
    return os.environ.get("GAMEPILOT_EXTENSION_DEV") == "1"


def _url(value: Any) -> str:
    if not isinstance(value, str) or len(value) > 2048:
        raise ValueError("扩展下载地址无效")
    parsed = urllib.parse.urlsplit(value)
    if parsed.username or parsed.password:
        raise ValueError("扩展下载地址必须使用 HTTPS")
    if parsed.scheme == "https":
        if parsed.hostname not in _ALLOWED_HOSTS:
            raise ValueError("扩展下载地址不在允许的域名内")
        return value
    if (
        parsed.scheme == "http"
        and _dev_mode()
        and parsed.hostname in _LOCAL_HOSTS
    ):
        return value
    raise ValueError("扩展下载地址必须使用 HTTPS")


def registry_url() -> str:
    return os.environ.get("GAMEPILOT_EXTENSION_REGISTRY", "").strip() or OFFICIAL_REGISTRY_URL


def _permissions(value: Any) -> list[str]:
    if value is None:
        return []
    if (
        not isinstance(value, list)
        or any(not isinstance(item, str) or not item for item in value)
        or len(set(value)) != len(value)
    ):
        raise ValueError("扩展权限列表无效")
    return value


def _asset(value: Any) -> dict[str, Any]:
    if not isinstance(value, dict):
        raise ValueError("扩展平台包无效")
    platform = value.get("platform")
    if not isinstance(platform, str) or platform not in _SUPPORTED_PLATFORMS:
        raise ValueError("扩展平台列表无效")
    digest = value.get("sha256")
    if not isinstance(digest, str) or not re.fullmatch(r"[0-9a-f]{64}", digest):
        raise ValueError("扩展校验值无效")
    size = value.get("size")
    if type(size) is not int or size <= 0 or size > MAX_ZIP_BYTES:
        raise ValueError("扩展包大小无效")
    return {
        "platform": platform,
        "download": _url(value.get("download")),
        "sha256": digest,
        "size": size,
    }


def _entry(value: Any) -> dict[str, Any]:
    if not isinstance(value, dict):
        raise ValueError("扩展索引条目无效")
    ident = component_id(value.get("id"))
    name = value.get("name")
    if not isinstance(name, str) or not name.strip() or len(name) > 256:
        raise ValueError("扩展名称无效")
    version = token(value.get("version"))
    api_version = value.get("apiVersion")
    if type(api_version) is not int or api_version != 1:
        raise ValueError("扩展 API 版本不受支持")
    platforms = value.get("platforms")
    if (
        not isinstance(platforms, list)
        or not platforms
        or any(not isinstance(item, str) or item not in _SUPPORTED_PLATFORMS for item in platforms)
        or len(set(platforms)) != len(platforms)
    ):
        raise ValueError("扩展平台列表无效")
    digest = value.get("sha256")
    if not isinstance(digest, str) or not re.fullmatch(r"[0-9a-f]{64}", digest):
        raise ValueError("扩展校验值无效")
    size = value.get("size")
    if type(size) is not int or size <= 0 or size > MAX_ZIP_BYTES:
        raise ValueError("扩展包大小无效")
    result = {
        "id": ident,
        "name": name,
        "version": version,
        "apiVersion": api_version,
        "platforms": platforms,
        "permissions": _permissions(value.get("permissions")),
        "download": _url(value.get("download")),
        "sha256": digest,
        "size": size,
    }
    assets = value.get("assets")
    if assets is not None:
        if not isinstance(assets, list) or not assets:
            raise ValueError("扩展平台包无效")
        parsed_assets = [_asset(item) for item in assets]
        asset_platforms = [item["platform"] for item in parsed_assets]
        if len(set(asset_platforms)) != len(asset_platforms) or set(asset_platforms) != set(platforms):
            raise ValueError("扩展平台包与平台列表不匹配")
        result["assets"] = parsed_assets
    for key in ("description", "publisher", "homepage", "minGamepilot"):
        item = value.get(key)
        if item is not None:
            if not isinstance(item, str) or not item.strip() or len(item) > 2048:
                raise ValueError("扩展索引字段无效")
            result[key] = item
    return result

def parse_index(data: bytes) -> dict[str, Any]:
    if len(data) > MAX_INDEX_BYTES:
        raise ValueError("扩展索引过大")
    try:
        value = json.loads(data.decode("utf-8"))
    except (UnicodeDecodeError, json.JSONDecodeError) as exc:
        raise ValueError("扩展索引格式无效") from exc
    if not isinstance(value, dict) or value.get("schemaVersion") != 1:
        raise ValueError("扩展索引版本不受支持")
    items = value.get("extensions")
    if not isinstance(items, list) or len(items) > 256:
        raise ValueError("扩展索引列表无效")
    entries = [_entry(item) for item in items]
    if len({item["id"] for item in entries}) != len(entries):
        raise ValueError("扩展索引包含重复 ID")
    return {"schemaVersion": 1, "extensions": entries}


def _open(url: str):
    request = urllib.request.Request(url, headers=_HEADERS)
    return urllib.request.urlopen(request, timeout=_TIMEOUT_SECONDS)


def fetch_index(url: str | None = None) -> dict[str, Any]:
    target = _url(url or registry_url())
    try:
        with _open(target) as response:
            _url(response.geturl())
            data = response.read(MAX_INDEX_BYTES + 1)
    except (urllib.error.URLError, TimeoutError) as exc:
        raise ValueError("扩展索引下载失败") from exc
    return parse_index(data)


def download(entry: dict[str, Any], destination: Path) -> None:
    digest = hashlib.sha256()
    received = 0
    try:
        with _open(entry["download"]) as response:
            _url(response.geturl())
            with destination.open("xb") as handle:
                while chunk := response.read(1024 * 1024):
                    received += len(chunk)
                    if received > entry["size"] or received > MAX_ZIP_BYTES:
                        raise ValueError("扩展包超过声明大小")
                    digest.update(chunk)
                    handle.write(chunk)
    except (urllib.error.URLError, TimeoutError) as exc:
        raise ValueError("扩展包下载失败") from exc
    if received != entry["size"] or digest.hexdigest() != entry["sha256"]:
        raise ValueError("扩展包校验失败")


def install(
    extension_id: str,
    callback: Callable[[dict[str, Any]], None] | None = None,
    index: dict[str, Any] | None = None,
    manager: Any = None,
) -> None:
    source = index if index is not None else fetch_index()
    entry = next((item for item in source["extensions"] if item["id"] == extension_id), None)
    if entry is None:
        raise ValueError("扩展仓库中没有这个扩展")
    platform = current_platform()
    assets = entry.get("assets")
    if assets:
        entry = next((item for item in assets if item["platform"] == platform), None)
        if entry is None:
            raise ValueError("扩展不支持当前平台")
    elif platform not in entry["platforms"]:
        raise ValueError("扩展不支持当前平台")
    if callback:
        callback({"state": "installing", "stage": "下载扩展", "progress": 0})
    target = manager if manager is not None else EXTENSIONS
    staging = Path(tempfile.mkdtemp(prefix="gamepilot-extension-"))
    try:
        archive = staging / "extension.zip"
        download(entry, archive)
        if callback:
            callback({"state": "installing", "stage": "安装扩展", "progress": 0})
        target.install(archive, callback)
    finally:
        shutil.rmtree(staging, ignore_errors=True)
