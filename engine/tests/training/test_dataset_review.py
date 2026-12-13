"""回放：列已录示范 / 读动作 / 取帧。与 dataset.save 同一磁盘格式。"""
from __future__ import annotations

import base64
import io
import json
from pathlib import Path
from typing import Any

import pytest

from gamepilot.rpc.stdio import RpcServer


@pytest.fixture()
def server(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> RpcServer:
    monkeypatch.setenv("GAMEPILOT_CONFIG_DIR", str(tmp_path / "config"))
    return RpcServer(io.StringIO(), io.StringIO())


def call(server: RpcServer, method: str, params: dict[str, Any]) -> dict[str, Any]:
    server.handle_line(json.dumps({"jsonrpc": "2.0", "id": 1, "method": method, "params": params}))
    stream = server._stdout
    assert isinstance(stream, io.StringIO)
    return json.loads(stream.getvalue().splitlines()[-1])


def test_list_read_and_frame_round_trip(server: RpcServer) -> None:
    started = call(server, "dataset.save", {"action": "start", "task": "清怪"})
    dataset_id = started["result"]["datasetId"]
    image = base64.b64encode(b"\xff\xd8a").decode()
    call(
        server,
        "dataset.save",
        {"action": "append", "datasetId": dataset_id, "index": 0, "frames": [{"image": image, "action": "W", "t": 1}]},
    )
    call(server, "dataset.save", {"action": "stop", "datasetId": dataset_id, "count": 1})

    listed = call(server, "dataset.list", {})["result"]["datasets"]
    assert [item["datasetId"] for item in listed] == [dataset_id]
    assert listed[0]["task"] == "清怪" and listed[0]["count"] == 1

    read = call(server, "dataset.read", {"datasetId": dataset_id})["result"]
    assert read["meta"]["task"] == "清怪"
    assert read["samples"][0]["action"] == "W"
    assert read["samples"][0]["frame"] == "frames/000001.jpg"

    frame = call(server, "dataset.frame", {"datasetId": dataset_id, "index": 0})["result"]
    assert base64.b64decode(frame["image"]) == b"\xff\xd8a"


def test_missing_frame_and_unsafe_ids_are_errors(server: RpcServer) -> None:
    started = call(server, "dataset.save", {"action": "start"})
    dataset_id = started["result"]["datasetId"]
    assert "error" in call(server, "dataset.frame", {"datasetId": dataset_id, "index": 3})
    assert "error" in call(server, "dataset.read", {"datasetId": "../x"})
