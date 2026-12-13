"""子进程调用辅助：统一「只收输出」的 `subprocess.run` 参数与 Windows 无窗口标志。

只收敛参数，不改错误语义：超时/非零退出码怎么处理仍由调用方决定
（`check` 默认 False，`timeout` 必传）。
"""

from __future__ import annotations

import subprocess
from collections.abc import Sequence
from typing import Any, Literal, overload


@overload
def run_capture(
    command: Sequence[str],
    *,
    timeout: float,
    text: Literal[True] = True,
    check: bool = False,
) -> subprocess.CompletedProcess[str]: ...


@overload
def run_capture(
    command: Sequence[str],
    *,
    timeout: float,
    text: Literal[False],
    check: bool = False,
) -> subprocess.CompletedProcess[bytes]: ...


def run_capture(
    command: Sequence[str],
    *,
    timeout: float,
    text: bool = True,
    check: bool = False,
) -> subprocess.CompletedProcess[Any]:
    """跑一条只收输出的命令（`capture_output` + 可选文本模式 + 统一超时/无窗口）。"""
    return subprocess.run(
        command,
        capture_output=True,
        text=text,
        timeout=timeout,
        check=check,
        stdin=subprocess.DEVNULL,
        creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0),
    )
