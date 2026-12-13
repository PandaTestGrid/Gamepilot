"""Proxy from the happyperf tool extension to its local collector component.

The collector is a normal local component (`modelComponent`); this service only
maps the extension's `perf.*` methods onto the component's `op` protocol, keeps
one active session per extension and enforces the two performance permissions.
"""

from __future__ import annotations

import contextlib
import threading
from pathlib import Path
from typing import Any

from ...config import config_dir
from ..model_components import MODEL_COMPONENTS

PERF_READ = frozenset(
    {
        "perf.capabilities",
        "perf.devices",
        "perf.apps",
        "perf.processes",
        "perf.metrics",
        "perf.job",
        "perf.poll",
        "perf.sessions",
    }
)
PERF_CONTROL = frozenset({"perf.start", "perf.cancel", "perf.stop", "perf.export"})
PERF_METHODS = PERF_READ | PERF_CONTROL

#: method → (component op, timeout ms). Every call must return quickly: the host
#: kills the whole component process when a component request times out.
_ROUTE: dict[str, tuple[str, int]] = {
    "perf.capabilities": ("hello", 15_000),
    "perf.devices": ("devices.list", 30_000),
    "perf.apps": ("apps.list", 40_000),
    "perf.processes": ("processes.list", 25_000),
    "perf.metrics": ("metrics.list", 15_000),
    "perf.start": ("session.start", 15_000),
    "perf.job": ("job.get", 10_000),
    "perf.cancel": ("job.cancel", 10_000),
    "perf.poll": ("session.poll", 15_000),
    "perf.stop": ("session.stop", 15_000),
    "perf.sessions": ("sessions.list", 15_000),
    "perf.export": ("export", 20_000),
}

_ALLOWED_KEYS: dict[str, frozenset[str]] = {
    "perf.capabilities": frozenset(),
    "perf.devices": frozenset(),
    "perf.apps": frozenset({"deviceId", "platform"}),
    "perf.processes": frozenset({"deviceId"}),
    "perf.metrics": frozenset({"platform", "mode"}),
    "perf.start": frozenset({"deviceId", "platform", "package", "mode", "metrics", "name"}),
    "perf.job": frozenset({"jobId"}),
    "perf.job_cancel": frozenset({"jobId"}),
    "perf.cancel": frozenset({"jobId"}),
    "perf.poll": frozenset({"sessionId", "cursor"}),
    "perf.stop": frozenset({"sessionId"}),
    "perf.sessions": frozenset(),
    "perf.export": frozenset({"sessionId", "dir"}),
}


class PerfService:
    def __init__(self, components: Any = None, data_root: Path | str | None = None) -> None:
        self._components = components if components is not None else MODEL_COMPONENTS
        self._data_root = Path(data_root) if data_root is not None else Path(config_dir()) / "perf"
        self._lock = threading.RLock()
        self._components_by_extension: dict[str, str] = {}
        self._hello: set[str] = set()

    def call(
        self,
        ident: str,
        component: str,
        method: str,
        payload: dict[str, Any],
        cancel_event: threading.Event | None = None,
    ) -> dict[str, Any]:
        if method not in _ROUTE:
            raise ValueError("未知性能方法")
        op, timeout = _ROUTE[method]
        data = self._clean_params(method, payload)

        with self._lock:
            self._components_by_extension[ident] = component
            self._hello.add(ident)

        # 每个请求都自带 dataDir：宿主会因任一次错误/超时重启 worker，
        # 独立的 hello 请求和后面的 op 之间可能被并发请求换掉 worker，
        # 新进程就会看到「缺少 dataDir」。放在同一条请求里才没有这个窗口。
        request: dict[str, Any] = {"op": op, "dataDir": str(self._data_root / ident), **data}
        return self._request(ident, component, request, timeout, cancel_event)

    def shutdown(self, ident: str | None = None) -> None:
        with self._lock:
            idents = [ident] if ident is not None else list(self._components_by_extension)
            targets = [(item, self._components_by_extension.get(item)) for item in idents]
            for item in idents:
                self._hello.discard(item)
        for _item, component in targets:
            if not component:
                continue
            # stop() 不会启动新进程；shutdown 事件留给进程自己的空闲回收。
            with contextlib.suppress(Exception):
                self._components.stop(component)

    def _request(
        self,
        ident: str,
        component: str,
        request: dict[str, Any],
        timeout_ms: int,
        cancel_event: threading.Event | None,
    ) -> dict[str, Any]:
        self._data_root.mkdir(parents=True, exist_ok=True)
        result = self._components.infer(component, request, timeout_ms, cancel_event)
        if not isinstance(result, dict):
            raise RuntimeError("采集组件响应格式错误")
        return result

    @staticmethod
    def _clean_params(method: str, payload: dict[str, Any]) -> dict[str, Any]:
        if not isinstance(payload, dict):
            raise ValueError("性能参数必须是对象")
        allowed = _ALLOWED_KEYS.get(method, frozenset())
        extra = set(payload) - allowed
        if extra:
            raise ValueError(f"不支持的参数: {', '.join(sorted(extra))}")
        data: dict[str, Any] = {}
        for key, value in payload.items():
            if isinstance(value, str):
                data[key] = value.strip()
            elif isinstance(value, list):
                data[key] = [str(item) for item in value]
            elif isinstance(value, int) and not isinstance(value, bool):
                data[key] = value
            else:
                raise ValueError(f"参数 {key} 类型不支持")
        if method in {"perf.apps", "perf.processes", "perf.start"} and not data.get("deviceId"):
            raise ValueError("deviceId 不能为空")
        if method == "perf.start":
            platform = str(data.get("platform") or "android")
            if platform not in {"android", "ios", "windows"}:
                raise ValueError("platform 必须是 android / ios / windows")
            if not data.get("package"):
                raise ValueError("package 不能为空")
            mode = str(data.get("mode") or "usb")
            if mode not in {"usb", "wifi"}:
                raise ValueError("mode 必须是 usb 或 wifi")
        if method in {"perf.job", "perf.cancel"} and not data.get("jobId"):
            raise ValueError("jobId 不能为空")
        if method in {"perf.poll", "perf.stop", "perf.export"} and not data.get("sessionId"):
            raise ValueError("sessionId 不能为空")
        if method == "perf.export" and not data.get("dir"):
            raise ValueError("dir 不能为空")
        return data
