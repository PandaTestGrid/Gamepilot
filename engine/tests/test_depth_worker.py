"""Depth subprocess protocol, lifetime, timeout and production routing."""
from __future__ import annotations

import io
import json
import threading
from unittest.mock import Mock

import pytest

from gamepilot.core import depth_worker
from gamepilot.rpc.stdio import RpcServer


class FakeProcess:
    def __init__(self, reply: str) -> None:
        self.stdin = io.StringIO()
        self.stdout = io.StringIO(reply)
        self.killed = False

    def poll(self) -> int | None:
        return -1 if self.killed else None

    def kill(self) -> None:
        self.killed = True

    def wait(self, timeout: float) -> int:
        return 0


def test_persistent_worker_reuses_transport(monkeypatch: pytest.MonkeyPatch) -> None:
    process = FakeProcess('{"id":1,"result":{"width":1}}\n{"id":2,"result":{"width":2}}\n')
    spawn = Mock(return_value=process)
    monkeypatch.setattr(depth_worker.subprocess, "Popen", spawn)
    worker = depth_worker.DepthWorker()
    assert worker.estimate("first") == {"width": 1}
    assert worker.estimate("second", input_size=280) == {"width": 2}
    requests = [json.loads(line) for line in process.stdin.getvalue().splitlines()]
    assert [item["id"] for item in requests] == [1, 2]
    assert requests[1]["input_size"] == 280
    assert spawn.call_count == 1
    assert spawn.call_args.args[0] == [depth_worker.sys.executable, "-m", "gamepilot.core.depth_worker"]
    worker.close()
    assert process.killed


def test_concurrent_calls_are_serialized(monkeypatch: pytest.MonkeyPatch) -> None:
    entered = threading.Event()
    release = threading.Event()
    process = FakeProcess("")
    reads = 0

    class Output:
        def readline(self, limit: int) -> str:
            nonlocal reads
            reads += 1
            if reads == 1:
                entered.set()
                assert release.wait(2)
            return json.dumps({"id": reads, "result": {"index": reads}}) + "\n"

        def close(self) -> None:
            release.set()

    process.stdout = Output()  # type: ignore[assignment]
    monkeypatch.setattr(depth_worker.subprocess, "Popen", lambda *args, **kwargs: process)
    worker = depth_worker.DepthWorker(busy_wait=.05)
    results = []
    first = threading.Thread(target=lambda: results.append(worker.estimate("first")))
    first.start()
    assert entered.wait(2)
    with pytest.raises(depth_worker.DepthBusyError, match="忙"):
        worker.estimate("second")
    assert len(process.stdin.getvalue().splitlines()) == 1
    release.set()
    first.join(2)
    assert results == [{"index": 1}]
    worker.close()


def test_timeout_kills_and_next_request_restarts(monkeypatch: pytest.MonkeyPatch) -> None:
    release = threading.Event()

    class BlockedOutput:
        def readline(self, limit: int) -> str:
            release.wait(2)
            return ""

        def close(self) -> None:
            release.set()

    first = FakeProcess("")
    first.stdout = BlockedOutput()  # type: ignore[assignment]
    second = FakeProcess('{"id":2,"result":{"ok":true}}\n')
    monkeypatch.setattr(depth_worker.subprocess, "Popen", Mock(side_effect=[first, second]))
    worker = depth_worker.DepthWorker(timeout=0.01)
    with pytest.raises(RuntimeError, match="超时"):
        worker.estimate("image")
    assert first.killed
    assert worker.estimate("new") == {"ok": True}
    worker.close()


@pytest.mark.parametrize("reply", ["not json\n", '{"id":99,"result":{}}\n', "", '{"id":1,"result":[]}\n'])
def test_corrupt_protocol_kills_worker(monkeypatch: pytest.MonkeyPatch, reply: str) -> None:
    process = FakeProcess(reply)
    monkeypatch.setattr(depth_worker.subprocess, "Popen", lambda *args, **kwargs: process)
    worker = depth_worker.DepthWorker()
    with pytest.raises(RuntimeError):
        worker.estimate("image")
    assert process.killed


def test_oversized_image_does_not_spawn(monkeypatch: pytest.MonkeyPatch) -> None:
    spawn = Mock()
    monkeypatch.setattr(depth_worker.subprocess, "Popen", spawn)
    with pytest.raises(ValueError, match="上限"):
        depth_worker.DepthWorker().estimate("x" * (depth_worker.MAX_IMAGE_CHARS + 1))
    spawn.assert_not_called()


def test_actual_subprocess_invalid_image_roundtrip() -> None:
    worker = depth_worker.DepthWorker()
    try:
        with pytest.raises(ValueError, match="image"):
            worker.estimate("invalid-image")
        process = worker._process
        assert process is not None and process.poll() is None
        with pytest.raises(ValueError, match="image"):
            worker.estimate("invalid-again")
        assert worker._process is process
    finally:
        worker.close()


def test_rpc_routes_estimate_only_to_worker(monkeypatch: pytest.MonkeyPatch) -> None:
    estimate = Mock(return_value={"isolated": True})
    monkeypatch.setattr(depth_worker, "estimate_isolated", estimate)
    output = io.StringIO()
    server = RpcServer(io.StringIO(), output)
    server.handle_line(json.dumps({"jsonrpc": "2.0", "id": 1, "method": "depth.estimate", "params": {
        "image": "data:image/png;base64,AA==", "inputSize": 280,
    }}))
    reply = json.loads(output.getvalue())
    assert reply["result"] == {"isolated": True}
    estimate.assert_called_once_with("data:image/png;base64,AA==", model=None, max_width=320, input_size=280)
