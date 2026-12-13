"""Bounded, retryable scan persistence; expensive encoders never own an RPC worker."""

from __future__ import annotations

import threading
from collections.abc import Callable
from concurrent.futures import Future, TimeoutError
from typing import Any

from ..nav import scan, store

SAVE_WAIT_SECONDS = 2.0
OPERATION_WAIT_SECONDS = 0.1


def save_result(
    item: scan.ScanSession, name: str, preview: Callable[..., dict[str, Any]],
    validate: Callable[[], Any],
) -> dict[str, Any]:
    """One save job per session. A timed-out RPC leaves the job and session intact."""
    # Cancellation must not queue behind an earlier pause waiting on work_lock.
    image = item.stop()
    if not item.operation_lock.acquire(timeout=OPERATION_WAIT_SECONDS):
        raise ValueError("采集操作处理中，请重试保存")
    try:
        validate()
        future = item.save_future
        if future is None:
            image = item.stop()
            if getattr(item, "base_map_id", None) is not None and not item.snapshot()["placed"]:
                raise ValueError("当前画面尚未在底图上定位，不能保存续采结果")
            if image is None or max(image.shape[:2]) < scan.MIN_FINAL_SIDE:
                raise ValueError("没有采到有效地图；采集已停止，请取消后重新采集")
            future = Future()
            item.save_future = future

            def persist() -> None:
                try:
                    if item.saved_map_id is None:
                        navmap = store.create_from_image(name, image, project_id=item.project_id,
                                                         coverage=item.saved_coverage())
                        item.saved_map_id = navmap.id
                    navmap = store.save_patch(item.saved_map_id, {"name": name})
                    future.set_result({"map": store.map_dict(navmap), **preview(image, navmap.processing)})
                except Exception as error:
                    future.set_exception(error)

            threading.Thread(target=persist, name=f"nav-save-{item.scan_id[:8]}", daemon=True).start()
    finally:
        item.operation_lock.release()
    try:
        return future.result(timeout=SAVE_WAIT_SECONDS)
    except TimeoutError as error:
        # Distinguish an encoder's own TimeoutError from our bounded wait.
        if future.done():
            if future.exception() is not None:
                with item.operation_lock:
                    if item.save_future is future:
                        item.save_future = None
            return future.result()
        raise ValueError("地图仍在保存，采集已停止；请重试保存（不会重复创建地图）") from error
    except Exception:
        with item.operation_lock:
            if item.save_future is future:
                item.save_future = None  # failed jobs can be retried, reusing saved_map_id
        raise
