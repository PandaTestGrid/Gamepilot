"""Collector data model: jobs, sessions and the wire shape of one sample."""

from __future__ import annotations

import json
import threading
import time
import uuid
from dataclasses import dataclass, field
from typing import Any


def new_id(prefix: str) -> str:
    return f"{prefix}_{uuid.uuid4().hex}"


class Job:
    """One asynchronous device operation (start/stop/export)."""

    def __init__(self, kind: str) -> None:
        self.id = new_id("job")
        self.kind = kind
        self.state = "queued"  # queued | running | done | failed | cancelled
        self.stage = "排队"
        self.progress = 0
        self.error: str | None = None
        self.result: dict[str, Any] | None = None
        self.created_at = time.time()
        self._cancel = threading.Event()

    def cancel(self) -> None:
        self._cancel.set()

    @property
    def cancelled(self) -> bool:
        return self._cancel.is_set()

    def check_cancelled(self) -> None:
        if self._cancel.is_set():
            raise RuntimeError("操作已取消")

    def set_stage(self, stage: str, progress: int) -> None:
        self.stage = stage
        self.progress = max(0, min(100, int(progress)))

    def done(self, result: dict[str, Any] | None = None) -> None:
        self.state = "done"
        self.stage = "完成"
        self.progress = 100
        self.result = result or {}

    def fail(self, message: str) -> None:
        self.state = "failed"
        self.stage = "失败"
        self.error = message

    def as_dict(self) -> dict[str, Any]:
        payload: dict[str, Any] = {
            "id": self.id,
            "kind": self.kind,
            "state": self.state,
            "stage": self.stage,
            "progress": self.progress,
        }
        if self.error:
            payload["error"] = self.error
        if self.result is not None:
            payload["result"] = self.result
        return payload


@dataclass
class Session:
    id: str
    device_id: str
    platform: str
    mode: str
    package: str
    case_name: str
    metrics: list[str]
    output_dir: str
    state: str = "starting"  # starting | running | stopping | stopped | failed
    error: str | None = None
    started_at_ns: int = 0
    stopped_at_ns: int = 0
    adapter: Any = None
    cursor: int = 0
    samples: list[Any] = field(default_factory=list)
    screenshots: list[tuple[int, str]] = field(default_factory=list)
    csv_path: str | None = None
    zip_path: str | None = None
    lock: threading.RLock = field(default_factory=threading.RLock)

    def append_samples(self, samples: list[Any]) -> None:
        with self.lock:
            self.samples.extend(samples)

    def append_screenshot(self, path: str, ts_ns: int) -> None:
        with self.lock:
            self.screenshots.append((int(ts_ns), str(path)))

    def poll(self, cursor: int, limit: int = 2000) -> dict[str, Any]:
        with self.lock:
            if cursor < 0:
                cursor = 0
            if cursor > len(self.samples):
                # 组件重启后游标失效：从头给，让面板自己按时间戳去重。
                cursor = 0
            start = cursor
            end = min(len(self.samples), start + limit)
            batch = [sample_to_wire(item) for item in self.samples[start:end]]
            shots = [
                {"ts": ts, "shotId": f"{ts}"}
                for ts, _path in self.screenshots
                if int(ts) >= (self.started_at_ns or 0)
            ][-50:]
            return {
                "cursor": end,
                "running": self.state in {"starting", "running", "stopping"},
                "state": self.state,
                "samples": batch,
                "screenshots": shots,
                **({"error": self.error} if self.error else {}),
            }


def _trim_extra(extra: Any) -> Any:
    if not extra:
        return None
    try:
        encoded = json.dumps(extra, ensure_ascii=False, allow_nan=False)
    except (TypeError, ValueError):
        return None
    return extra if len(encoded) <= 512 else None


def sample_to_wire(sample: Any) -> dict[str, Any]:
    value = getattr(sample, "value", None)
    item: dict[str, Any] = {
        "key": str(getattr(sample, "key", "")),
        "ts": int(getattr(sample, "timestamp_ns", 0)),
        "value": None if value is None else float(value),
    }
    extra = _trim_extra(getattr(sample, "extra", None))
    if extra:
        item["extra"] = extra
    return item
