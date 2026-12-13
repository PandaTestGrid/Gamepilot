"""Device release shares input's wire ordering and bypasses unrelated RPC work."""

from __future__ import annotations

import io
import json
import threading
from typing import Any

import pytest

from gamepilot.rpc.stdio import RpcServer


@pytest.mark.parametrize("saturate_shared", [False, True])
def test_release_follows_queued_input_without_waiting_for_shared_pool(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Any, saturate_shared: bool
) -> None:
    monkeypatch.setenv("GAMEPILOT_WORKSPACE_DIR", str(tmp_path))
    monkeypatch.setenv("GAMEPILOT_CONFIG_DIR", str(tmp_path))
    server = RpcServer(io.StringIO(), io.StringIO())
    unblock_shared = threading.Event()
    saturated = threading.Event()
    input_started = threading.Event()
    unblock_input = threading.Event()
    released = threading.Event()
    count_lock = threading.Lock()
    count = 0
    calls: list[str] = []

    def request(method: str, index: int) -> str:
        return json.dumps({"jsonrpc": "2.0", "id": index, "method": method, "params": {"index": index}}) + "\n"

    def blocked(params: dict[str, Any]) -> dict[str, Any]:
        nonlocal count
        with count_lock:
            count += 1
            if count == 8:
                saturated.set()
        unblock_shared.wait(5)
        return {}

    def input_event(params: dict[str, Any]) -> dict[str, Any]:
        if params["index"] == 10:
            input_started.set()
            assert unblock_input.wait(3)
        calls.append(f"input:{params['index']}")
        return {"ok": True}

    def release(params: dict[str, Any]) -> dict[str, Any]:
        calls.append("release")
        released.set()
        return {"ok": True}

    def incoming() -> Any:
        if saturate_shared:
            for index in range(8):
                yield request("test.blocked", index)
            assert saturated.wait(2)
        yield request("device.input", 10)
        assert input_started.wait(2)
        yield request("device.input", 11)
        yield request("device.release", 12)
        unblock_input.set()
        assert released.wait(2), "release queued behind unrelated shared-pool jobs"
        assert calls == ["input:10", "input:11", "release"]
        yield request("device.input", 13)
        unblock_shared.set()

    server._handlers["test.blocked"] = blocked
    server._handlers["device.input"] = input_event
    server._handlers["device.release"] = release
    server._stdin = incoming()
    try:
        assert server.serve_forever() == 0
    finally:
        unblock_input.set()
        unblock_shared.set()
    assert calls == ["input:10", "input:11", "release", "input:13"]
