"""Real native publisher + ScanSession throughput on thin rendered text.

No matcher stubs or artificial consumer sleeps: changing renderer phase and JPEG
quality are capture artifacts, while every frame retains a known source pose.
"""
from __future__ import annotations

import json
import os
import threading
import time
from dataclasses import asdict
from pathlib import Path
from types import SimpleNamespace

import numpy as np
import pytest

from gamepilot.core.frame import Frame
from gamepilot.core.image_codec import write_image_file
from gamepilot.nav import scan as scan_module
from gamepilot.nav.canvas_sources import CanvasSources
from gamepilot.nav.scan import ScanSession
from gamepilot.sessions.frame_subscribers import FrameSubscribers

from .test_registration_thin_text_sequence import rendered_crop, thin_settings_page
from .test_scan import wait_until


@pytest.mark.parametrize("count,step", [(118, 17), (300, 6)], ids=["fast-four-seconds", "sustained-ten-seconds"])
def test_native_thin_text_phase_stream_catches_up_without_overflow(count: int, step: int, monkeypatch: pytest.MonkeyPatch) -> None:
    page = thin_settings_page()
    width, height = 632, 570
    last_top = (count - 1) * step
    # Prepare immutable source captures outside the clocked publisher. This tests
    # the real consumer, not timing variation in fixture text/JPEG construction.
    images = [rendered_crop(page, index * step, index, "varying-phase-jpeg") for index in range(count)]
    for image in images:
        image.flags.writeable = False
    subscribers = FrameSubscribers()
    source = SimpleNamespace(frame_subscribers=subscribers,
                             _latest_frame=Frame(image=images[0], size=(width, height), index=0),
                             _stop=threading.Event(), capture_error=None)
    session = ScanSession(source, (0, 0, 1, 1), poll_interval=.001)
    assert session._frame_buffer is not None
    session._frame_buffer.max_frames = 32  # Never enlarge the production budget.
    errors: list[BaseException] = []
    samples: list[dict] = []
    producer_finished = threading.Event()
    paused = threading.Event()
    resume_producer = threading.Event()
    abort = threading.Event()
    midpoint = count // 2
    finished_at: list[float] = []

    def produce() -> None:
        try:
            deadline = time.perf_counter()
            for index in range(1, count):
                if abort.is_set():
                    break
                if index == midpoint:
                    # Source motion stops before pause, so this intentionally
                    # exercises control lifecycle without inventing a jump.
                    paused.set()
                    if not resume_producer.wait(10):
                        raise TimeoutError("test coordinator did not resume producer")
                    deadline = time.perf_counter()
                deadline += 1 / 30
                if abort.wait(max(0, deadline - time.perf_counter())):
                    break
                frame = Frame(image=images[index], size=(width, height), index=index)
                source._latest_frame = frame
                subscribers.publish(frame)
                samples.append(session.snapshot())
        except BaseException as error:
            errors.append(error)
        finally:
            finished_at.append(time.perf_counter())
            producer_finished.set()

    decisions = []
    feed_attempts = []
    failed_provenance = []
    capture_provenance = os.environ.get("GAMEPILOT_CAPTURE_STREAM_PROVENANCE") == "1"
    original_verify = CanvasSources.verify

    def observed_verify(owner, old, seen, new, position, pose):
        result = original_verify(owner, old, seen, new, position, pose)
        if capture_provenance and result is None and len(failed_provenance) < 3:
            failed_provenance.append((old.copy(), seen.copy(), new.copy(),
                                      {"position": position, "pose": pose,
                                       "complete": owner.complete,
                                       "records": [asdict(record) for record in owner.records],
                                       "processedSourceIndex": session._last_index,
                                       "priorAttempts": list(feed_attempts)}))
        return result

    monkeypatch.setattr(CanvasSources, "verify", observed_verify)
    original_feed = session._stitcher.feed
    candidate_indices = {}

    def observed_feed(crop, **kwargs):
        attempt_diagnostic = kwargs.get("diagnostic")
        if attempt_diagnostic is None:
            attempt_diagnostic = {}
            kwargs["diagnostic"] = attempt_diagnostic
        queue_before = session.snapshot()["bufferFrames"]
        began = time.perf_counter()
        outcome = original_feed(crop, **kwargs)
        frame_index = candidate_indices.get(id(crop))
        feed_attempts.append({"speculative": kwargs.get("speculative", False),
                              "sourceIndex": frame_index, "queueBefore": queue_before,
                              "outcome": outcome.value,
                              "ms": round((time.perf_counter() - began) * 1000, 2),
                              "position": session._stitcher.frame_rect,
                              "diagnostic": dict(attempt_diagnostic)})
        return outcome

    monkeypatch.setattr(session._stitcher, "feed", observed_feed)
    original_selector = scan_module.candidate_offset

    def observed_selector(frames, *, reference=None):
        candidate_indices.update({id(frame.crop): frame.index for frame in frames})
        began = time.perf_counter()
        offset = original_selector(frames, reference=reference)
        decisions.append({"head": frames[0].index, "tail": frames[-1].index,
                          "count": len(frames), "offset": offset,
                          "ms": round((time.perf_counter() - began) * 1000, 2)})
        return offset

    monkeypatch.setattr(scan_module, "candidate_offset", observed_selector)
    session.start()
    producer = threading.Thread(target=produce, name="thin-text-native-publisher", daemon=True)
    producer.start()
    try:
        assert paused.wait(count / 30 + 3), session.snapshot()
        assert wait_until(lambda: session.snapshot()["bufferFrames"] == 0
                          and session.snapshot()["sourceFrameIndex"] == midpoint - 1, timeout=3), session.snapshot()
        before = session.snapshot()
        pause_started = time.perf_counter()
        assert session.set_paused(True)["paused"]
        assert time.perf_counter() - pause_started < .2
        assert session.snapshot()["bufferFrames"] == 0
        assert session.snapshot()["placed"] == before["placed"]
        assert not session.set_paused(False)["paused"]
        resume_producer.set()
        assert producer_finished.wait(count / 30 + 3), session.snapshot()
        producer.join(timeout=1)
        assert not errors
        assert wait_until(lambda: session.snapshot()["sourceFrameIndex"] == count - 1
                          and session.snapshot()["bufferFrames"] == 0, timeout=3), session.snapshot()
        # Queue acknowledgement precedes publication; require a fully published
        # final native geometry as well, not merely an empty queue.
        assert wait_until(lambda: abs(session.snapshot()["height"] - (height + last_top)) <= 1, timeout=1), session.snapshot()
        status = session.snapshot()
        x, y, actual_width, actual_height = session._stitcher.frame_rect
        peak = max(item["bufferFrames"] for item in samples)
        gap_counts = status["unaligned"]
        drain_seconds = time.perf_counter() - finished_at[0]
        print(f"thin-text stream: inputs={count} step={step} peakQueue={peak} "
              f"placed={status['placed']} unaligned={gap_counts} "
              f"nativeRect={(x, y, actual_width, actual_height)} "
              f"map={(status['width'], status['height'])} drainSeconds={drain_seconds:.3f}")
        assert status["active"] and status["error"] is None
        assert peak <= 32 and status["bufferDropped"] == 0
        assert status["bufferFrames"] == status["bufferBytes"] == 0
        assert abs(x) <= 1 and abs(y - last_top) <= 1
        assert (actual_width, actual_height) == (width, height)
        assert status["width"] <= width + 1
        assert drain_seconds <= 4  # Three-second catchup plus final publication.
        assert np.array_equal(session._stitcher.last_reference, images[-1])
        image = session.stop()
        assert image is not None and abs(image.shape[0] - (height + last_top)) <= 1
    finally:
        from collections import Counter

        feed_times = [attempt["ms"] for attempt in feed_attempts]
        fast_hits = sum(bool(attempt["diagnostic"].get("source_fast_path")) for attempt in feed_attempts)
        render_fallback_hits = sum(bool(attempt["diagnostic"].get("source_canvas_provenance")) for attempt in feed_attempts)
        print(f"thin-text feed summary: count={len(feed_attempts)} fastHits={fast_hits} renderFallbackHits={render_fallback_hits} "
              f"p95Ms={np.percentile(feed_times, 95) if feed_times else 0:.2f} "
              f"meanMs={np.mean(feed_times) if feed_times else 0:.2f} "
              f"maxMs={max(feed_times, default=0):.2f} "
              f"outcomes={dict(Counter(attempt['outcome'] for attempt in feed_attempts))}")
        print(f"thin-text first attempts={feed_attempts[:5]}")
        print(f"thin-text slow/rejected attempts={sorted(feed_attempts, key=lambda item: (item['outcome'] != 'placed', item['ms']), reverse=True)[:5]}")
        print(f"thin-text selector offsets={dict(Counter(item['offset'] for item in decisions))} "
              f"lastDecisions={decisions[-5:]} final={session.snapshot() | {'preview': '<omitted>'}}")
        abort.set()
        resume_producer.set()
        session.cancel()
        producer.join(timeout=2)
        session._thread.join(timeout=2)
        if capture_provenance:
            # Encoding and disk IO happen only after capture/consumer shutdown.
            directory = Path.cwd().parent / ".tmp" / "stream-provenance" / session.scan_id
            directory.mkdir(parents=True, exist_ok=True)
            for index, (old, seen, new, metadata) in enumerate(failed_provenance):
                write_image_file(directory / f"{index}-old.png", old)
                write_image_file(directory / f"{index}-seen.png", seen.astype(np.uint8) * 255)
                write_image_file(directory / f"{index}-new.png", new)
                (directory / f"{index}.json").write_text(json.dumps(metadata, ensure_ascii=False, indent=2), encoding="utf-8")
            (directory / "attempts.json").write_text(json.dumps({"feeds": feed_attempts, "decisions": decisions}, ensure_ascii=False, indent=2), encoding="utf-8")
            print(f"thin-text bounded provenance evidence={directory}")
    assert not producer.is_alive() and not session._thread.is_alive()
    assert not subscribers._callbacks
