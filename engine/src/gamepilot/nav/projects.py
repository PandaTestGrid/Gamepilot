"""Small project registries; map images retain their original ID and directory.

Two independent registries share the same shape: ``map`` projects own map images,
``target-follow`` projects only name target-follow documents. The target-follow
registry is seeded once from the map registry so existing projects keep showing up.
"""
from __future__ import annotations

import json
import threading
import uuid
from typing import Any

from . import store

DEFAULT_PROJECT = "default"
KIND_MAP = "map"
KIND_TARGET_FOLLOW = "target-follow"
KINDS = (KIND_MAP, KIND_TARGET_FOLLOW)
_FILES = {KIND_MAP: "projects.json", KIND_TARGET_FOLLOW: "target-follow-projects.json"}
_LOCK = threading.RLock()


def _kind(raw: Any) -> str:
    kind = KIND_MAP if raw is None else raw
    if kind not in KINDS:
        raise ValueError("项目类型无效")
    return kind


def _read(kind: str = KIND_MAP) -> list[dict[str, str]]:
    path = store.maps_root() / _FILES[kind]
    if not path.exists():
        if kind == KIND_TARGET_FOLLOW:
            seeded = _read(KIND_MAP)
            _write(kind, seeded)
            return seeded
        return [{"id": DEFAULT_PROJECT, "name": "默认项目"}]
    try:
        raw = json.loads(path.read_text(encoding="utf-8"))
        if not isinstance(raw, list) or len(raw) > 500:
            raise ValueError("项目列表无效")
        seen: set[str] = {DEFAULT_PROJECT}
        names = {"默认项目".casefold()}
        result = [{"id": DEFAULT_PROJECT, "name": "默认项目"}]
        for item in raw:
            if not isinstance(item, dict) or set(item) != {"id", "name"}:
                raise ValueError("项目无效")
            identifier, name = item["id"], item["name"]
            if not isinstance(identifier, str) or len(identifier) != 32 or any(c not in "0123456789abcdef" for c in identifier):
                raise ValueError("项目 id 无效")
            if identifier in seen or not isinstance(name, str) or not name.strip() or len(name) > 100 or name.casefold() in names:
                raise ValueError("项目重复或名称无效")
            result.append({"id": identifier, "name": name})
            seen.add(identifier)
            names.add(name.casefold())
        return result
    except (OSError, ValueError, TypeError) as error:
        raise ValueError(f"项目清单损坏：{error}") from error


def _write(kind: str, items: list[dict[str, str]]) -> None:
    store._atomic_write(store.maps_root() / _FILES[kind], json.dumps(items[1:], ensure_ascii=False).encode("utf-8"))


def list_projects(kind: Any = None) -> list[dict[str, str]]:
    with _LOCK:
        return _read(_kind(kind))


def require_project(raw: Any = None) -> str:
    identifier = DEFAULT_PROJECT if raw is None else raw
    if not isinstance(identifier, str) or not any(item["id"] == identifier for item in list_projects(KIND_MAP)):
        raise ValueError("项目不存在")
    return identifier


def create(name: object, kind: Any = None) -> dict[str, str]:
    if not isinstance(name, str) or not name.strip() or len(name.strip()) > 100:
        raise ValueError("项目名称必须为 1..100 个字符")
    clean = name.strip()
    kind = _kind(kind)
    with _LOCK:
        items = _read(kind)
        if any(item["name"].casefold() == clean.casefold() for item in items):
            raise ValueError("项目名称已存在")
        if len(items) >= 500:
            raise ValueError("项目最多 500 个")
        item = {"id": uuid.uuid4().hex, "name": clean}
        _write(kind, [*items, item])
        return item
