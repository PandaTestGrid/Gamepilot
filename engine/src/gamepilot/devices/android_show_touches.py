"""Explicit current-user Android show_touches setting; no mirror restart."""

from __future__ import annotations

from typing import Any

from .proc import run_capture


def _settings(controller: Any, operation: str, *values: str) -> str:
    channel = controller._scrcpy
    if channel is None:
        raise RuntimeError("已连接设备没有可用的 scrcpy 通道")
    result = run_capture(
        [channel.adb_path, "-s", str(controller.serial), "shell", "settings", "--user", "current", operation,
         "system", "show_touches", *values],
        timeout=10, text=False,
    )
    output = result.stdout.decode("utf-8").strip()
    error = result.stderr.decode("utf-8").strip()
    if result.returncode or error:
        raise RuntimeError(error or output or "无法访问 Android show_touches 设置")
    return output


def get_show_touches(controller: Any) -> bool:
    value = _settings(controller, "get")
    # Android defaults an absent SHOW_TOUCHES key to disabled for USER_CURRENT.
    # `settings get` prints the literal "null" for that ordinary initial state.
    # Keep malformed/empty responses as errors rather than hiding command failures.
    if value not in {"0", "1", "null"}:
        raise RuntimeError(f"Android show_touches 返回了无效值: {value!r}")
    return value == "1"


def set_show_touches(controller: Any, enabled: bool) -> bool:
    if type(enabled) is not bool:
        raise ValueError("enabled 必须是布尔值")
    output = _settings(controller, "put", "1" if enabled else "0")
    if output:
        raise RuntimeError(f"Android show_touches 写入失败: {output}")
    actual = get_show_touches(controller)
    if actual != enabled:
        raise RuntimeError("Android show_touches 写入后校验失败")
    return actual
