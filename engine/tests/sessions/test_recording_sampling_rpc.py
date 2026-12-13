"""Recording sampling is validated at the RPC boundary, before device access."""
from __future__ import annotations

from io import BytesIO
from typing import Any, cast

import pytest

from gamepilot.rpc.recording import register
from gamepilot.rpc.stdio import RpcServer


class Manager:
    def __init__(self) -> None:
        self.values: list[int] = []

    def get(self, device_id: str) -> Manager:
        assert device_id == "dev"
        return self

    def start_recording(self, sample_every: int = 1) -> dict[str, Any]:
        self.values.append(sample_every)
        return {"recordingId": "test"}


def test_rpc_forwards_default_and_custom_sampling() -> None:
    server = RpcServer(BytesIO(), BytesIO())
    server._handlers.clear()
    manager = Manager()
    register(server, cast(Any, manager))
    handler = server._handlers["recording.start"]
    handler({"deviceId": "dev"})
    handler({"deviceId": "dev", "sampleEvery": 5})
    handler({"deviceId": "dev", "sampleEvery": 300})
    assert manager.values == [1, 5, 300]


@pytest.mark.parametrize("value", [True, False, 0, -1, 301, 1.0, 5.5, "5", None])
def test_rpc_rejects_invalid_sample_every(value: object) -> None:
    server = RpcServer(BytesIO(), BytesIO())
    server._handlers.clear()
    manager = Manager()
    register(server, cast(Any, manager))
    with pytest.raises(ValueError, match="sampleEvery"):
        server._handlers["recording.start"]({"deviceId": "dev", "sampleEvery": value})
    assert manager.values == []
