"""Bounded isolated preview segmentation lifecycle, independent of detection pools."""
from __future__ import annotations

import atexit
import queue
import threading
from typing import Any

from .segmentation_output import validate
from .segmentation_runtime import asset_paths, bootstrap, model_catalog, python_candidates, resolve_model
from .worker_ipc import read_message_blocking, write_message
from .worker_process import spawn_worker, stop_worker


class SegmentationBusyError(RuntimeError):
    """Transient: another caller (e.g. the live preview) holds the single worker."""


class SegmentationService:
    def __init__(self, timeout: float = 90) -> None:
        self.timeout = timeout
        self.lock = threading.Lock()
        self.process: Any = None
        self.python: str | None = None
        self.capabilities: dict[str, Any] = {}
        self.reason: str | None = None
        self.assets = asset_paths()

    def _discard(self) -> None:
        process, self.process = self.process, None
        if process is not None:
            # Kill first, so an exchange blocked in read cannot deadlock pipe close.
            if process.poll() is None:
                process.kill()
            stop_worker(process)

    def release(self) -> dict[str, bool]:
        with self.lock:
            self._discard()
        return {"released": True}

    def _exchange(self, payload: dict[str, Any]) -> dict[str, Any]:
        replies: queue.Queue[Any] = queue.Queue(maxsize=1)
        process = self.process

        def run() -> None:
            try:
                write_message(process.stdin, payload)
                replies.put(read_message_blocking(process.stdout, label="分割"))
            except Exception as exc:
                replies.put(exc)

        threading.Thread(target=run, daemon=True, name="segmentation-io").start()
        try:
            reply = replies.get(timeout=self.timeout)
            if isinstance(reply, Exception):
                raise reply
            if not isinstance(reply, dict):
                raise RuntimeError("分割 worker 响应无效")
            return reply
        except Exception as exc:
            self._discard()
            raise RuntimeError(f"分割 worker 通信失败或超时：{exc}") from exc

    def _ensure(self) -> None:
        if self.process is not None and self.process.poll() is None:
            return
        self._discard()
        errors = []
        self.assets = asset_paths()
        for python in python_candidates():
            try:
                command, env = bootstrap(python)
                self.process = spawn_worker(command, env=env)
                reply = self._exchange({"assets": self.assets})
                if reply.get("type") != "ready":
                    raise RuntimeError(reply.get("error", "worker 握手失败"))
                self.python = python
                self.capabilities = reply["capabilities"]
                self.reason = None
                return
            except Exception as exc:
                errors.append(f"{python}: {exc}")
                self._discard()
        self.reason = "; ".join(errors) or "未找到外部 Python；设置 GAMEPILOT_SEGMENTATION_PYTHON"
        raise RuntimeError(self.reason)

    def status(self, mode: str = "yoloe", model: str | None = None) -> dict[str, Any]:
        if mode not in ("yoloe", "semantic"):
            raise ValueError("mode 必须是 yoloe 或 semantic")
        if not self.lock.acquire(blocking=False):
            return {"available": False, "mode": mode, "model": model, "models": model_catalog(self.assets), "runtime": {"state": "busy", "python": self.python, "provider": "cpu"}}
        try:
            try:
                self._ensure()
                reason = None if self.capabilities.get(mode) else self.capabilities.get("semanticReason", "依赖不可用")
                if not resolve_model(mode, model, self.assets).exists():
                    reason = "本地分割模型不存在"
                available = reason is None
            except Exception as exc:
                available, reason = False, str(exc)
            return {"available": available, "mode": mode, "model": model or ("yoloe-11s-seg.pt" if mode == "yoloe" else "segformer-b0-ade"), "models": model_catalog(self.assets), "runtime": {"state": "ready" if available else "unavailable", "python": self.python, "provider": self.capabilities.get("provider", "cpu"), "textPrompts": self.capabilities.get("text", False), **({"reason": reason} if reason else {})}}
        finally:
            self.lock.release()

    def estimate(self, params: dict[str, Any]) -> dict[str, Any]:
        request = validate(params)
        # Wait briefly instead of failing: the preview pane and a navigation run share
        # this one worker and both poll continuously.
        if not self.lock.acquire(timeout=3.0):
            raise SegmentationBusyError("分割预览忙，请稍后重试")
        try:
            self._ensure()
            if not self.capabilities.get(request["mode"]):
                raise RuntimeError(self.capabilities.get("semanticReason") or "分割运行时不支持此模式")
            if request["textPrompts"] and not self.capabilities.get("text"):
                raise RuntimeError("YOLOE 文字提示依赖 clip 不可用；请配置隔离运行时依赖")
            reply = self._exchange(request)
            if reply.get("type") == "error":
                self.reason = str(reply.get("error"))
                raise RuntimeError(self.reason)
            if not {"maskImage", "classes", "targetId", "width", "height"} <= reply.keys():
                self._discard()
                raise RuntimeError("分割 worker 返回缺少掩码")
            return reply
        finally:
            self.lock.release()


service = SegmentationService()
atexit.register(service.release)
