from __future__ import annotations

import threading
from concurrent.futures import ThreadPoolExecutor

import pytest
from test_vision import detect_payload, vision  # noqa: F401


def test_cancel_stops_leased_worker_and_does_not_queue(vision):  # noqa: F811
    entered = threading.Event()
    stopped = threading.Event()

    class Blocking:
        def __init__(self, **kwargs):
            pass

        def preview(self, *args, **kwargs):
            entered.set()
            assert stopped.wait(3)
            raise RuntimeError("worker stopped")

        def shutdown(self):
            stopped.set()

    vision.factory = Blocking
    cancel = threading.Event()
    with ThreadPoolExecutor() as pool:
        future = pool.submit(vision.detect, detect_payload(), cancel)
        assert entered.wait(2)
        with pytest.raises(RuntimeError, match="busy"):
            vision.detect(detect_payload())
        cancel.set()
        with pytest.raises(RuntimeError):
            future.result(timeout=3)
    assert stopped.is_set()
    assert not vision._pool


def test_precancel_does_not_load_model(vision):  # noqa: F811
    cancel = threading.Event()
    cancel.set()
    with pytest.raises(RuntimeError, match="cancelled"):
        vision.detect(detect_payload(), cancel)
    assert not vision._pool
