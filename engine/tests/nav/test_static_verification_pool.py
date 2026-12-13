"""Lazy bounded validation workers do not turn pause/stop into joins."""
from __future__ import annotations

import threading
import time
from concurrent.futures import ThreadPoolExecutor

import pytest

from gamepilot.nav.static_verification_pool import VerificationPool


def test_lazy_pool_and_closed_calls_never_execute_functions():
    pool = VerificationPool()
    assert pool._executor is None
    pool.close_nonblocking()
    assert pool._executor is None
    assert pool.run(lambda: pytest.fail("closed phase ran"), lambda: pytest.fail("closed strict ran")) is None


def test_two_workers_run_concurrently_and_close_never_waits():
    pool = VerificationPool()
    barrier = threading.Barrier(3)
    release = threading.Event()
    identities = []

    def blocked():
        identities.append(threading.get_ident())
        barrier.wait(timeout=2)
        assert release.wait(2)
        return 7

    with ThreadPoolExecutor(max_workers=1) as consumer:
        future = consumer.submit(pool.run, blocked, blocked)
        try:
            barrier.wait(timeout=2)
            assert len(set(identities)) == 2
            assert pool._executor._max_workers == 2
            began = time.perf_counter()
            pool.close_nonblocking()
            pool.close_nonblocking()
            assert time.perf_counter() - began < .2
            assert not future.done()
            assert pool.run(lambda: 1, lambda: 2) is None
        finally:
            release.set()
        assert future.result(timeout=2) is None


def test_results_preserve_order_and_failure_waits_for_other_task():
    pool = VerificationPool()
    assert pool.run(lambda: "phase", lambda: "strict") == ("phase", "strict")
    entered, release = threading.Event(), threading.Event()

    def failure():
        raise ValueError("proof failed")

    def blocked():
        entered.set()
        assert release.wait(2)

    with ThreadPoolExecutor(max_workers=1) as consumer:
        future = consumer.submit(pool.run, failure, blocked)
        try:
            assert entered.wait(1)
            assert not future.done()
        finally:
            release.set()
        with pytest.raises(ValueError, match="proof failed"):
            future.result(timeout=2)
    pool.close_nonblocking()


def test_submit_close_race_is_bounded_and_has_no_runtime_error():
    for _ in range(20):
        pool = VerificationPool()
        with ThreadPoolExecutor(max_workers=2) as racers:
            running = racers.submit(pool.run, lambda: 1, lambda: 2)
            closing = racers.submit(pool.close_nonblocking)
            closing.result(timeout=1)
            assert running.result(timeout=1) in (None, (1, 2))
        assert pool.run(lambda: 3, lambda: 4) is None


def test_scan_pause_keeps_workers_but_stop_closes_without_waiting():
    from gamepilot.nav.scan import ScanSession

    from .test_scan import FakeDeviceSession

    session = ScanSession(FakeDeviceSession(), (0, 0, 1, 1))
    barrier = threading.Barrier(3)
    release = threading.Event()

    def blocked():
        barrier.wait(timeout=2)
        assert release.wait(2)
        return True

    with ThreadPoolExecutor(max_workers=1) as consumer:
        future = consumer.submit(session._verification_pool.run, blocked, blocked)
        try:
            barrier.wait(timeout=2)
            began = time.perf_counter()
            assert session.set_paused(True)["paused"]
            assert not session._verification_pool._closed
            session.cancel()
            assert time.perf_counter() - began < .2
            assert session._verification_pool._closed
        finally:
            release.set()
        assert future.result(timeout=2) is None


def test_scan_worker_finally_releases_verification_pool(monkeypatch):
    from gamepilot.nav.scan import ScanSession

    from .test_scan import FakeDeviceSession

    session = ScanSession(FakeDeviceSession(), (0, 0, 1, 1))

    def crash():
        raise ValueError("worker failure")

    monkeypatch.setattr(session, "_consume_once", crash)
    session._run()
    assert session._verification_pool._closed
    assert session.snapshot()["state"] == "error"
