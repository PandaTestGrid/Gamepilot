"""`jev.json` 的磁盘读写：定位、读取、原子保存（与 `policy.json` / `graph.json` 平级）。

位置：`<工作流目录>/jev.json`。规则与 `policy_store.py` 一致：

- 没有选择工作流时 `jev_path("")` 返回空串，调用方据此返回「没有 Jev 配置」；
- 写盘用「同目录临时文件 + `os.replace`」，中途崩溃不会留下半截 JSON；
- 保存前先按 `jev_config.normalize_automation` 校验；磁盘上已有的 `jev.json` 读不回来时
  **拒绝覆盖** —— 坏数据也是用户的数据，宁可报错让他备份/修好。
"""

from __future__ import annotations

import contextlib
import json
import os
import tempfile
import threading
from typing import Any

from .config import JevConfigError, normalize_automation, validate_automation

__all__ = ["JEV_FILE", "JEV_WRITE_LOCK", "has_jev", "jev_path", "load_jev", "save_jev"]

#: 工作流目录下的文件名（与 graph.json / policy.json 平级）
JEV_FILE = "jev.json"
#: 同一进程内的写串行化；读走原子替换后的完整文件，不需要锁
JEV_WRITE_LOCK = threading.Lock()


def jev_path(project_root: str) -> str:
    """工作流目录下的 jev.json 路径；没选工作流时返回空串（不伪造路径）。"""
    root = project_root or ""
    return os.path.join(root, JEV_FILE) if root else ""


def has_jev(project_root: str) -> bool:
    path = jev_path(project_root)
    return bool(path) and os.path.isfile(path)


def load_jev(project_root: str) -> dict[str, Any] | None:
    """读并校验 jev.json；文件不存在返回 `None`，读不出来/不合法抛 `JevConfigError`。

    新建 Jev 工作流时会写一份 `{}` 当"类型占位文件"（让目录一眼能看出类型）：
    空对象 = 还没配置自动化，按 `None` 处理（界面显示空积木图）。
    """
    path = jev_path(project_root)
    if not path:
        raise JevConfigError("还没有选择脚本（工作流）")
    if not os.path.isfile(path):
        return None
    try:
        with open(path, encoding="utf-8") as handle:
            raw = json.load(handle)
    except OSError as error:
        raise JevConfigError(f"jev.json 读不出来（{path}）：{error}") from error
    except ValueError as error:
        raise JevConfigError(f"jev.json 不是合法 JSON（{path}）：{error}") from error
    if raw == {}:
        return None
    errors = validate_automation(raw)
    if errors:
        detail = "；".join(errors[:12]) + ("（还有更多）" if len(errors) > 12 else "")
        raise JevConfigError(f"jev.json 校验失败（{path}）：{detail}")
    return normalize_automation(raw)


def save_jev(project_root: str, payload: object) -> dict[str, Any]:
    """校验后原子写盘，返回落盘的规范化文档。

    - 新数据不合法 → `JevConfigError`，磁盘上的旧文件原样保留；
    - 旧文件存在但读不出来 → 拒绝覆盖；
    - 目录不存在不会自动创建（与 `Project.ensure` 的边界一致）。
    """
    path = jev_path(project_root)
    if not path:
        raise JevConfigError("还没有选择脚本（工作流）")
    normalized = normalize_automation(payload)
    text = json.dumps(normalized, ensure_ascii=False, indent=2, allow_nan=False) + "\n"
    with JEV_WRITE_LOCK:
        if os.path.isfile(path):
            load_jev(project_root)  # 读不回来就抛，绝不覆盖坏文件
        _write_atomic(path, text)
    return normalized


def _write_atomic(path: str, text: str) -> None:
    directory = os.path.dirname(path) or "."
    try:
        handle_fd, temp_path = tempfile.mkstemp(prefix=".jev-", suffix=".tmp", dir=directory)
    except OSError as error:
        raise JevConfigError(f"jev.json 无法写入（{directory}）：{error}") from error
    try:
        with os.fdopen(handle_fd, "w", encoding="utf-8", newline="\n") as handle:
            handle.write(text)
            handle.flush()
            os.fsync(handle.fileno())
        os.replace(temp_path, path)
    except OSError as error:
        with contextlib.suppress(OSError):
            os.unlink(temp_path)
        raise JevConfigError(f"jev.json 保存失败（{path}）：{error}") from error
    except BaseException:
        with contextlib.suppress(OSError):
            os.unlink(temp_path)
        raise
