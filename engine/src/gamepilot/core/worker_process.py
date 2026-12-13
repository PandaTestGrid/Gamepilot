"""OCR / YOLO 子进程的启动、停止与 worker 主循环骨架。

子进程只用 stdin/stdout 说话（stderr 可选落盘）；两点是平台相关的：Windows 上
必须带 `CREATE_NO_WINDOW`（否则每起一个 worker 就弹一个黑框），停止时要先关管道
再 terminate，2 秒不退再 kill。ready 握手与业务消息的语义留在各自 manager 里
（YOLO 的 ready 多一个 `device` 字段，不合并）。
"""

from __future__ import annotations

import contextlib
import logging
import os
import subprocess
import sys
from collections.abc import Callable, Iterator, Mapping, Sequence
from typing import IO, Any

#: Windows 下 Popen 的 CREATE_NO_WINDOW：不弹控制台窗口。
_CREATE_NO_WINDOW = 0x08000000


def spawn_worker(
    command: Sequence[str],
    *,
    env: Mapping[str, str] | None = None,
    stderr: IO[bytes] | int | None = subprocess.DEVNULL,
) -> subprocess.Popen[bytes]:
    """起一个父子间只用 stdin/stdout 通信的子进程（Windows 上不弹窗口）。"""
    return subprocess.Popen(
        list(command),
        stdin=subprocess.PIPE,
        stdout=subprocess.PIPE,
        stderr=stderr,
        env=None if env is None else dict(env),
        close_fds=True,
        creationflags=_CREATE_NO_WINDOW if os.name == "nt" else 0,
    )


def stop_worker(proc: subprocess.Popen[bytes] | None) -> None:
    """关管道 → terminate → 等 2s → kill → 等 1s。幂等，可传 None。"""
    if proc is None:
        return
    for pipe in (proc.stdin, proc.stdout):
        if pipe is not None:
            with contextlib.suppress(Exception):
                pipe.close()
    if proc.poll() is None:
        proc.terminate()
        try:
            proc.wait(timeout=2.0)
        except subprocess.TimeoutExpired:
            proc.kill()
            proc.wait(timeout=1.0)


_protocol_stream: IO[bytes] | None = None


@contextlib.contextmanager
def protocol_output() -> Iterator[IO[bytes]]:
    """Keep a private IPC handle; route Python and native-library stdout to stderr.

    tqdm/ONNX/torch may write to fd 1 directly, bypassing redirect_stdout.
    Never try to resynchronize pickle frames after such untrusted output.
    """
    global _protocol_stream
    if _protocol_stream is not None:
        yield _protocol_stream
        return
    original = sys.stdout
    original.flush()
    saved_fd = os.dup(original.fileno())
    protocol = os.fdopen(os.dup(saved_fd), "wb", buffering=0)
    try:
        os.dup2(sys.stderr.fileno(), original.fileno())
        _protocol_stream = protocol
        with contextlib.redirect_stdout(sys.stderr):
            yield protocol
    finally:
        _protocol_stream = None
        # Flush before restoring fd 1 so buffered library output cannot leak.
        with contextlib.suppress(Exception):
            original.flush()
            sys.stderr.flush()
        os.dup2(saved_fd, original.fileno())
        os.close(saved_fd)
        protocol.close()


def serve_worker(
    handle: Callable[[Any], Any],
    *,
    logger: logging.Logger,
    failure_log: str,
    accept: Callable[[Any], bool] | None = None,
    output: IO[bytes] | None = None,
) -> int:
    """worker 主循环：读 job → handle → 写结果；单条命令失败只回 error 帧。

    `accept` 由各 worker 决定「什么才算一条 job」（OCR 只拒绝 None，YOLO 要求 dict），
    判定语义不合并。
    """
    from .worker_ipc import read_message_blocking, write_message

    accepted = accept or (lambda job: isinstance(job, dict))
    stdin = sys.stdin.buffer
    stdout = output if output is not None else sys.stdout.buffer
    while True:
        try:
            job = read_message_blocking(stdin)
        except (EOFError, OSError, BrokenPipeError):
            return 0
        if not accepted(job):
            return 0
        try:
            write_message(stdout, handle(job))
        except Exception as exc:
            logger.exception(failure_log)
            try:
                write_message(stdout, {"type": "error", "error": str(exc)})
            except Exception:
                return 1
