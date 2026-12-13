"""`policy.json` 的磁盘读写：定位、读取、原子保存（完全不碰 graph.json）。

位置：`<工作流目录>/policy.json`，与 `graph.json` 平级。**"没有选择工作流"是一等状态**：
`policy_path("")` 返回空串，调用方据此返回「没有策略」而不是伪造一个磁盘路径。

写盘用「同目录临时文件 + `os.replace`」：中途崩溃不会留下半截 JSON。保存/读取用**草稿档校验**
（允许结构没搭完的半成品，编辑器实时保存）；运行前 `policy.run.start` 再做「能不能跑」的完整校验。
磁盘上已有的 `policy.json` 读不回来时**拒绝覆盖** —— 坏数据也是用户的数据，宁可报错让他备份/修好，
也不要悄悄替换成新的空策略。
"""

from __future__ import annotations

import contextlib
import json
import os
import tempfile
import threading
from typing import Any

from .policy import POLICY_FILE, PolicyError, normalize_policy

__all__ = ["POLICY_WRITE_LOCK", "has_policy", "load_policy", "policy_path", "save_policy"]

#: 同一进程内的写串行化；读走原子替换后的完整文件，不需要锁
POLICY_WRITE_LOCK = threading.Lock()


def policy_path(project_root: str) -> str:
    """工作流目录下的 policy.json 路径；没选工作流时返回空串（不伪造路径）。"""
    root = project_root or ""
    return os.path.join(root, POLICY_FILE) if root else ""


def has_policy(project_root: str) -> bool:
    path = policy_path(project_root)
    return bool(path) and os.path.isfile(path)


def load_policy(project_root: str) -> dict[str, Any] | None:
    """读并校验 policy.json；文件不存在返回 `None`，读不出来/不合法抛 `PolicyError`。

    新建行为树工作流时会写一份 `{}` 当"类型占位文件"（让目录一眼能看出类型）：
    空对象 = 还没搭策略，按 `None` 处理（界面显示模板入口，不伪造一棵树）。
    """
    path = policy_path(project_root)
    if not path:
        raise PolicyError("还没有选择工作流（工作流目录为空）")
    if not os.path.isfile(path):
        return None
    try:
        with open(path, encoding="utf-8") as handle:
            raw = json.load(handle)
    except OSError as error:
        raise PolicyError(f"policy.json 读不出来（{path}）：{error}") from error
    except ValueError as error:
        raise PolicyError(f"policy.json 不是合法 JSON（{path}）：{error}") from error
    if raw == {}:
        return None
    try:
        # 草稿档：允许结构没搭完（编辑器实时保存的半成品），运行前 policy.run.start 会完整校验。
        return normalize_policy(raw, runnable=False)
    except ValueError as error:
        raise PolicyError(f"policy.json 校验失败（{path}）：{error}") from error


def save_policy(project_root: str, payload: object) -> dict[str, Any]:
    """规范化后原子写盘，返回落盘的文档。

    - 存储层只拦「数据本身坏了」（非对象/未知字段/非法 id/重复 id/超量等），
      结构没搭完的草稿照常保存——编辑器要实时存；运行前由 `policy.run.start` 完整校验；
    - 旧文件存在但读不出来 → 拒绝覆盖（同 graph.json 的「坏数据不静默清空」）；
    - 目录不存在不会自动创建（与 `Project.ensure` 的边界一致）。
    """
    path = policy_path(project_root)
    if not path:
        raise PolicyError("还没有选择工作流（工作流目录为空）")
    normalized = normalize_policy(payload, runnable=False)
    text = json.dumps(normalized, ensure_ascii=False, indent=2, allow_nan=False) + "\n"
    with POLICY_WRITE_LOCK:
        if os.path.isfile(path):
            load_policy(project_root)  # 读不回来就抛，绝不覆盖坏文件
        _write_atomic(path, text)
    return normalized


def _write_atomic(path: str, text: str) -> None:
    directory = os.path.dirname(path) or "."
    try:
        handle_fd, temp_path = tempfile.mkstemp(prefix=".policy-", suffix=".tmp", dir=directory)
    except OSError as error:
        raise PolicyError(f"policy.json 无法写入（{directory}）：{error}") from error
    try:
        with os.fdopen(handle_fd, "w", encoding="utf-8", newline="\n") as handle:
            handle.write(text)
            handle.flush()
            os.fsync(handle.fileno())
        os.replace(temp_path, path)
    except OSError as error:
        with contextlib.suppress(OSError):
            os.unlink(temp_path)
        raise PolicyError(f"policy.json 保存失败（{path}）：{error}") from error
    except BaseException:
        with contextlib.suppress(OSError):
            os.unlink(temp_path)
        raise
