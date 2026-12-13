"""Device-independent, bounded asynchronous OCR jobs for edited map images."""
from __future__ import annotations

import atexit
import threading
import time
import uuid
from typing import Any

import cv2
import numpy as np

from ..core.frame import Frame
from ..core.geometry import Rect
from ..core.ocr import OcrManager


class MapOcrJobs:
    def __init__(self) -> None:
        self.manager = OcrManager()
        self.lock = threading.RLock()
        self.jobs: dict[str, dict[str, Any]] = {}
        self.active: str | None = None
        atexit.register(self.close)

    def close(self) -> None:
        self.manager.cancel_recognize()

    def start(self, map_id: str, image: np.ndarray, notify: Any) -> dict[str, Any]:
        with self.lock:
            if self.active:
                raise ValueError("地图文字识别正在进行")
            if not self.manager.is_downloaded():
                raise ValueError("OCR 模型未就绪，请先加载 OCR 模型")
            now = time.monotonic()
            self.jobs = {key: value for key, value in self.jobs.items() if now - value["created"] < 600}
            while len(self.jobs) >= 8:
                self.jobs.pop(next(iter(self.jobs)))
            height, width = image.shape[:2]
            scale = min(1.0, 2048 / max(width, height))
            iw, ih = max(1, round(width * scale)), max(1, round(height * scale))
            work = cv2.resize(image, (iw, ih), interpolation=cv2.INTER_AREA) if scale < 1 else image
            job_id = uuid.uuid4().hex
            metadata = {"jobId": job_id, "mapId": map_id, "width": width, "height": height, "inputWidth": iw, "inputHeight": ih, "scale": scale}
            self.jobs[job_id] = {"created": now, **metadata, "state": "pending"}
            self.active = job_id

            def complete(result: dict[str, Any]) -> None:
                with self.lock:
                    job = self.jobs.get(job_id)
                    if job is None or job["state"] != "pending":
                        return
                    state = "cancelled" if result.get("cancelled") else "error" if result.get("error") else "completed"
                    job.update(state=state, result=result)
                    if self.active == job_id:
                        self.active = None
                notify("nav.image.ocr.result", {**metadata, "state": state, **result})

            try:
                self.manager.begin_recognize(Frame(image=work, size=(iw, ih)), Rect(0, 0, 1, 1), on_complete=complete)
            except Exception:
                self.active = None
                self.jobs.pop(job_id, None)
                raise
            return {"accepted": True, **metadata, "state": "pending"}

    def status(self, job_id: str) -> dict[str, Any]:
        with self.lock:
            job = self.jobs.get(job_id)
            if job is None or time.monotonic() - job["created"] >= 600:
                raise ValueError("地图文字识别任务不存在或已过期")
            return {key: value for key, value in job.items() if key != "created"}

    def cancel(self, job_id: str) -> dict[str, Any]:
        with self.lock:
            self.status(job_id)
            if self.active == job_id:
                self.manager.cancel_recognize()
            return self.status(job_id)
