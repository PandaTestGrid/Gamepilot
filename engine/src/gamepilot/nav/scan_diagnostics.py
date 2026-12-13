"""Local-only, best-effort scan evidence. One bounded background write per session.

``observe(outcome, reference, current, metadata)`` accepts the immutable last
placed native BGR frame and current native BGR frame, never a preview/canvas.
Call before dropping those references. No network access or matcher decisions.
"""
from __future__ import annotations

import copy
import hashlib
import logging
import marshal
import re
import threading
import time
from collections import deque
from pathlib import Path
from types import ModuleType
from typing import Any

import cv2
import numpy as np

from ..core.image_codec import write_image_file
from . import registration, stitcher, store

LOGGER = logging.getLogger(__name__)
ALGORITHM_VERSION = "native-pyramid-consensus-diagnostics-v1"
MAX_FRAME_SIDE = 4096
MAX_TRACE_FRAMES = 16
MAX_TRACE_BYTES = 64 * 1024 * 1024


def _loaded_fingerprint(extra_modules: tuple[ModuleType, ...] = ()) -> dict[str, Any]:
    # Hash loaded code objects, NOT potentially changed files on disk after boot.
    digest = hashlib.sha256()
    modules = (registration, stitcher, *extra_modules)
    constants: dict[str, dict[str, Any]] = {}
    for module in modules:
        constants[module.__name__] = {name: value for name, value in vars(module).items()
                                      if name.isupper() and isinstance(value, (str, int, float))}
        for name, value in sorted(vars(module).items()):
            code = getattr(value, "__code__", None)
            if code is not None:
                digest.update(name.encode())
                digest.update(marshal.dumps(code))
            elif isinstance(value, type) and value.__module__ == module.__name__:
                for method_name, method in sorted(vars(value).items()):
                    implementations = (method.fget, method.fset, method.fdel) if isinstance(method, property) else (getattr(method, "__func__", method),)
                    for implementation in implementations:
                        code = getattr(implementation, "__code__", None)
                        if code is not None:
                            digest.update(method_name.encode())
                            digest.update(marshal.dumps(code))
    digest.update(repr(constants).encode())
    return {"version": ALGORITHM_VERSION, "sha256": digest.hexdigest(), "constants": constants,
            "modules": {module.__name__: str(Path(module.__file__).resolve()) for module in modules}}


_LOADED_FINGERPRINT = _loaded_fingerprint()


def algorithm_fingerprint() -> dict[str, Any]:
    """Identity captured from the imported matcher, unchanged by later disk edits."""
    return copy.deepcopy(_LOADED_FINGERPRINT)


def _snapshot(frame: np.ndarray) -> np.ndarray:
    if frame.dtype != np.uint8 or frame.ndim != 3 or frame.shape[2] != 3 or min(frame.shape[:2]) < 1:
        raise ValueError("diagnostic frames must be native uint8 BGR")
    height, width = frame.shape[:2]
    if max(height, width) > MAX_FRAME_SIDE:
        scale = MAX_FRAME_SIDE / max(height, width)
        return cv2.resize(frame, (max(1, round(width * scale)), max(1, round(height * scale))), interpolation=cv2.INTER_AREA)
    return frame.copy()


class ScanDiagnostics:
    def __init__(self, scan_id: str, project_id: str, *, failure_threshold: int = stitcher.MAX_FAILURES,
                 log_interval_seconds: float = 5.0, pipeline_modules: tuple[ModuleType, ...] = ()) -> None:
        self.scan_id = scan_id
        self.project_id = project_id
        self.failure_threshold = max(1, failure_threshold)
        self.log_interval_seconds = max(0.0, log_interval_seconds)
        self._failures = 0
        self._last_log = float("-inf")
        self._attempted = False
        self._error_reported = False
        self._pending: tuple[np.ndarray, np.ndarray, dict[str, Any]] | None = None
        self._trace: deque[tuple[np.ndarray, dict[str, Any]]] = deque()
        self._trace_bytes = 0
        self._worker: threading.Thread | None = None
        self._lock = threading.Lock()
        self.directory: Path | None = None
        self.saved_path: Path | None = None
        self.write_error: str | None = None
        self.fingerprint = _loaded_fingerprint(pipeline_modules) if pipeline_modules else algorithm_fingerprint()
        LOGGER.info("nav scan algorithm scan=%s fingerprint=%s", scan_id, self.fingerprint)

    def reset_failure(self) -> None:
        self._failures = 0
        self._pending = None

    def observe(self, outcome: Any, reference: np.ndarray | None, current: np.ndarray,
                metadata: dict[str, Any]) -> None:
        """Never propagate diagnostic failures into capture; IO/encoding run off-thread.

        Only ``unaligned`` counts. Waiting/unchanged/skipped break the consecutive
        failure streak and release its pending evidence. The first rejected pair
        is snapshotted once per streak; only crossing the failure threshold writes
        it. The first crossing consumes the session budget, including write errors;
        there are no retries or queued frame jobs.
        """
        try:
            with self._lock:
                self._observe(getattr(outcome, "value", outcome), reference, current, metadata)
        except Exception as error:
            self.write_error = str(error)
            # One error per session, not one error per incoming frame.
            self._attempted = True
            self._pending = None
            self._trace.clear()
            self._trace_bytes = 0
            if not self._error_reported:
                self._error_reported = True
                LOGGER.warning("nav scan diagnostics unavailable scan=%s: %s", self.scan_id, error)

    def _remember(self, outcome: str, current: np.ndarray, metadata: dict[str, Any]) -> None:
        if current.nbytes > MAX_TRACE_BYTES:
            return
        # Native buffered ROI ownership is immutable. Legacy callers may reuse
        # writable arrays, so freeze those at observation rather than during IO.
        image = current if not current.flags.writeable else current.copy()
        image.flags.writeable = False
        record = {"outcome": outcome, "metadata": copy.deepcopy(metadata), "native_shape": list(image.shape)}
        self._trace.append((image, record))
        self._trace_bytes += image.nbytes
        while len(self._trace) > MAX_TRACE_FRAMES or self._trace_bytes > MAX_TRACE_BYTES:
            image, _ = self._trace.popleft()
            self._trace_bytes -= image.nbytes

    def _observe(self, outcome: str, reference: np.ndarray | None, current: np.ndarray,
                 metadata: dict[str, Any]) -> None:
        if not self._attempted:
            self._remember(outcome, current, metadata)
        if outcome != "unaligned":
            self.reset_failure()
            return
        self._failures += 1
        now = time.monotonic()
        if self._failures == 1 or now - self._last_log >= self.log_interval_seconds:
            self._last_log = now
            LOGGER.warning("nav scan alignment rejected scan=%s failures=%s metadata=%s",
                           self.scan_id, self._failures, metadata)
        if self._attempted:
            return
        if self._failures == 1 and reference is not None:
            # Freeze the FIRST rejected pair. Later failures may have scrolled to
            # unrelated content and are useful only as the persistence trigger.
            old, new = _snapshot(reference), _snapshot(current)
            old.flags.writeable = new.flags.writeable = False
            payload = {"schema_version": 1, "scan_id": self.scan_id, "project_id": self.project_id,
                       "algorithm": copy.deepcopy(self.fingerprint), "metadata": copy.deepcopy(metadata),
                       "frames": {
                           "reference": {"file": "reference.png", "native_shape": list(reference.shape), "saved_shape": list(old.shape)},
                           "current": {"file": "current.png", "native_shape": list(current.shape), "saved_shape": list(new.shape)}}}
            self._pending = (old, new, payload)
        if self._failures < self.failure_threshold:
            return
        self._attempted = True
        trace = list(self._trace)
        self._trace.clear()
        self._trace_bytes = 0
        if self._pending is None:
            LOGGER.warning("nav scan diagnostics skipped scan=%s: no first-failure native pair", self.scan_id)
            return
        old, new, payload = self._pending
        self._pending = None
        payload.update(failure_count=self._failures, triggerFrameIndex=metadata.get("frameIndex"),
                       triggerMetadata=copy.deepcopy(metadata))
        self._worker = threading.Thread(target=self._write, args=(old, new, payload, trace),
                                        name=f"nav-diagnostics-{self.scan_id[:8]}", daemon=True)
        self._worker.start()

    def _write(self, old: np.ndarray, new: np.ndarray, payload: dict[str, Any],
               trace: list[tuple[np.ndarray, dict[str, Any]]]) -> None:
        try:
            # Project means the navigation registry, NOT Project.root (workflow).
            from .projects import require_project
            project_id = require_project(self.project_id)
            if not re.fullmatch(r"[a-f0-9]{32}", self.scan_id):
                raise ValueError("invalid scan id")
            self.directory = store.maps_root() / "diagnostics" / project_id / self.scan_id
            self.directory.mkdir(parents=True, exist_ok=False)
            write_image_file(self.directory / "reference.png", old)
            write_image_file(self.directory / "current.png", new)
            import json
            trace_records = []
            if trace:
                (self.directory / "trace").mkdir()
                for ordinal, (image, record) in enumerate(trace):
                    frame_index = record["metadata"].get("frameIndex")
                    filename = f"trace/{ordinal:02d}-{frame_index}.png"
                    write_image_file(self.directory / filename, image)
                    trace_records.append({**record, "file": filename})
                indices = [record["metadata"].get("frameIndex") for record in trace_records]
                trace_payload = {"schema_version": 1, "scan_id": self.scan_id, "frames": trace_records,
                                 "source_indices": indices, "native_bytes": sum(image.nbytes for image, _ in trace)}
                store._atomic_write(self.directory / "trace.json", json.dumps(trace_payload, ensure_ascii=False, indent=2, allow_nan=False).encode("utf-8"))
                payload["trace"] = {"file": "trace.json", "count": len(trace_records), "source_indices": indices}
            # Metadata is the completion marker, written only after all images.
            store._atomic_write(self.directory / "diagnostic.json",
                                json.dumps(payload, ensure_ascii=False, indent=2, allow_nan=False).encode("utf-8"))
            self.saved_path = self.directory / "diagnostic.json"
            LOGGER.warning("nav scan diagnostic saved scan=%s path=%s", self.scan_id, self.saved_path)
        except Exception as error:
            self.write_error = str(error)
            LOGGER.warning("nav scan diagnostic write failed scan=%s path=%s: %s", self.scan_id, self.directory, error)
        finally:
            trace.clear()  # No session-long native-image retention after artifact IO.

    def wait(self, timeout: float | None = None) -> bool:
        """Testing/shutdown helper only; capture must never wait for this job."""
        if self._worker is not None:
            self._worker.join(timeout)
            return not self._worker.is_alive()
        return True
