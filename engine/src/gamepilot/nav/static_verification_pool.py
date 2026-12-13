"""Session-owned, lazy two-worker validation; never owns placement or publication."""
from __future__ import annotations

import threading
from collections.abc import Callable
from concurrent.futures import CancelledError, ThreadPoolExecutor
from typing import Any


class VerificationPool:
    """One stitching consumer submits exactly two pure jobs per synchronous call.

    No next-frame work is queued: the consumer waits for both results. Stop may
    close the pool concurrently without waiting for running immutable validation.
    """
    def __init__(self) -> None:
        self._lock = threading.Lock()
        self._executor: ThreadPoolExecutor | None = None
        self._closed = False

    def run(self, phase: Callable[[], Any], strict: Callable[[], Any]) -> tuple[Any, Any] | None:
        with self._lock:
            if self._closed:
                return None
            if self._executor is None:
                self._executor = ThreadPoolExecutor(max_workers=2, thread_name_prefix="nav-verify")
            first = self._executor.submit(phase)
            second = self._executor.submit(strict)
        # Always settle both tasks, even if one raises: the single consumer must
        # never start the next frame while a preceding verifier still owns caches.
        error: BaseException | None = None
        results = []
        for future in (first, second):
            try:
                results.append(future.result())
            except CancelledError:
                results.append(None)
                error = error or CancelledError()
            except BaseException as caught:
                results.append(None)
                error = error or caught
        with self._lock:
            if self._closed:
                return None
        if isinstance(error, CancelledError):
            return None
        if error is not None:
            raise error
        return results[0], results[1]

    def close_nonblocking(self) -> None:
        with self._lock:
            if self._closed:
                return
            self._closed = True
            executor, self._executor = self._executor, None
        if executor is not None:
            executor.shutdown(wait=False, cancel_futures=True)
