"""示范数据采集 RPC：start → append → stop，帧与动作按 index 对齐。"""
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


def call(server: RpcServer, params: dict[str, Any]) -> dict[str, Any]:
    server.handle_line(json.dumps({"jsonrpc": "2.0", "id": 1, "method": "dataset.save", "params": params}))
    stream = server._stdout
    assert isinstance(stream, io.StringIO)
    return json.loads(stream.getvalue().splitlines()[-1])


def test_records_frames_and_actions_with_stable_indices(server: RpcServer) -> None:
    started = call(server, {"action": "start", "task": "清怪", "keyBindings": "LB -> 普攻", "intervalMs": 200})
    assert "result" in started
    dataset_id = started["result"]["datasetId"]
    directory = Path(started["result"]["dir"])

    image = base64.b64encode(b"\xff\xd8jpeg").decode()
    appended = call(
        server,
        {"action": "append", "datasetId": dataset_id, "index": 0, "frames": [{"image": image, "action": "0 0 0 ; W ; W ; W ; W ; W ; W", "t": 12.5}]},
    )
    assert appended["result"] == {"count": 1}

    lines = (directory / "actions.jsonl").read_text(encoding="utf-8").splitlines()
    assert json.loads(lines[0]) == {
        "index": 0,
        "t": 12.5,
        "action": "0 0 0 ; W ; W ; W ; W ; W ; W",
        "frame": "frames/000001.jpg",
    }
    assert (directory / "frames" / "000001.jpg").read_bytes() == b"\xff\xd8jpeg"

    stopped = call(server, {"action": "stop", "datasetId": dataset_id, "count": 1})
    assert stopped["result"]["count"] == 1
    meta = json.loads((directory / "meta.json").read_text(encoding="utf-8"))
    assert meta["task"] == "清怪" and meta["count"] == 1


def test_reset_erases_only_selected_dataset_and_restarts_indices(server: RpcServer) -> None:
    started = call(server, {"action": "start", "task": "test", "intervalMs": 200})["result"]
    other = call(server, {"action": "start"})["result"]
    image = base64.b64encode(b"old").decode()
    for item in [started, other]:
        call(server, {"action": "append", "datasetId": item["datasetId"], "index": 0,
                      "frames": [{"image": image, "action": "old", "t": 0}]})
        call(server, {"action": "stop", "datasetId": item["datasetId"], "count": 1})
    directory = Path(started["dir"])
    response = call(server, {"action": "reset", "datasetId": started["datasetId"]})
    assert response["result"] == {"count": 0}
    assert not list((directory / "frames").iterdir())
    assert (directory / "actions.jsonl").read_text(encoding="utf-8") == ""
    meta = json.loads((directory / "meta.json").read_text(encoding="utf-8"))
    assert meta["count"] == 0 and "finishedAt" not in meta
    assert meta["task"] == "test" and meta["intervalMs"] == 200
    assert (Path(other["dir"]) / "frames" / "000001.jpg").read_bytes() == b"old"
    call(server, {"action": "append", "datasetId": started["datasetId"], "index": 0,
                  "frames": [{"image": base64.b64encode(b"new").decode(), "action": "new", "t": 1}]})
    records = (directory / "actions.jsonl").read_text(encoding="utf-8").splitlines()
    assert len(records) == 1 and json.loads(records[0])["action"] == "new"
    assert (directory / "frames" / "000001.jpg").read_bytes() == b"new"


@pytest.mark.parametrize("dataset_id", ["../escape", "a/b", "", "x" * 65])
def test_rejects_unsafe_dataset_ids(server: RpcServer, dataset_id: str) -> None:
    response = call(server, {"action": "append", "datasetId": dataset_id, "frames": []})
    assert "error" in response


def test_unknown_dataset_and_bad_frames_are_reported(server: RpcServer) -> None:
    assert "error" in call(server, {"action": "append", "datasetId": "missing", "frames": []})
    started = call(server, {"action": "start"})
    dataset_id = started["result"]["datasetId"]
    assert "error" in call(server, {"action": "append", "datasetId": dataset_id, "frames": []})
    assert "error" in call(
        server,
        {"action": "append", "datasetId": dataset_id, "frames": [{"image": "not base64!", "action": "", "t": 0}]},
    )
