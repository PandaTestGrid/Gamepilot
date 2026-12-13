"""OCR / YOLO 子进程共用的线程数限制与长度前缀 pickle IPC。

两个 worker（`ocr_worker` / `yolo_worker`）说的是同一套协议：4 字节大端长度 +
pickle 帧。这些函数原本长在 `core/ocr.py` 里，`yolo.py` 与两个 worker 反向
import 私有函数；抽到这里后 `core/` 内的依赖方向恢复正常。

错误文案默认沿用 OCR 的措辞（`label` 可覆盖），已有日志/报错保持不变。
"""

from __future__ import annotations

import contextlib
import os
import pickle
import struct
import threading
from typing import IO, Any

import cv2

#: 错误文案里的进程名。OCR 先落地，YOLO 复用同一套帧格式时保持现有措辞。
LABEL = "OCR"
#: 单帧上限：超过基本只可能是对面往 stdout 写了别的东西（协议不同步），不是合法帧。
MAX_FRAME_BYTES = 64 * 1024 * 1024


def limit_runtime_threads() -> None:
    """限制 ONNX / OpenMP 线程数：默认会吃满所有核，把截图与触控饿死。"""
    os.environ.setdefault("OMP_NUM_THREADS", "1")
    os.environ.setdefault("MKL_NUM_THREADS", "1")
    os.environ.setdefault("OPENBLAS_NUM_THREADS", "1")
    os.environ.setdefault("NUMEXPR_NUM_THREADS", "1")
    with contextlib.suppress(Exception):
        cv2.setNumThreads(1)


def write_message(stream: IO[bytes], obj: Any) -> None:
    data = pickle.dumps(obj, protocol=4)
    stream.write(struct.pack(">I", len(data)))
    stream.write(data)
    stream.flush()


def read_message_blocking(stream: IO[bytes], *, label: str = LABEL) -> Any:
    header = stream.read(4)
    if not header or len(header) < 4:
        raise EOFError(f"{label} 子进程已关闭")
    (size,) = struct.unpack(">I", header)
    if size > MAX_FRAME_BYTES:
        # 帧头不可能这么大：几乎只有一种成因 —— 对面往 stdout 写了非 IPC 的东西（协议不同步）。
        # 把前几个字节当文本带出来，比只报"消息过大"好查得多（打包版 OCR 加载失败就是这么查出来的）。
        head = header.decode("utf-8", "replace")
        raise RuntimeError(f"{label} 消息过大（帧头 {size} 字节，stdout 上先出现了 {head!r}：协议不同步？）")
    buf = stream.read(size)
    if len(buf) < size:
        raise EOFError(f"{label} 消息不完整")
    return pickle.loads(buf)


def read_message(stream: IO[bytes], timeout: float, *, label: str = LABEL) -> Any:
    holder: list[Any] = []
    errors: list[BaseException] = []
    done = threading.Event()

    def run() -> None:
        try:
            holder.append(read_message_blocking(stream, label=label))
        except BaseException as exc:
            errors.append(exc)
        finally:
            done.set()

    threading.Thread(target=run, name="worker-ipc-read", daemon=True).start()
    if not done.wait(timeout):
        raise TimeoutError(f"{label} 子进程响应超时")
    if errors:
        raise errors[0]
    return holder[0]
