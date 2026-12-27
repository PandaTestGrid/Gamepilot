"""Persistent automation timeline: append, recall, retention and RPC validation."""

from __future__ import annotations

import base64
import json
from pathlib import Path
from typing import Any

import pytest

from gamepilot.core import automation_history as history
from gamepilot.rpc import automation_history as history_rpc

JPEG = base64.b64encode(b"\xff\xd8\xff\xd9").decode("ascii")
PNG = base64.b64encode(b"\x89PNG\r\n\x1a\n").decode("ascii")


def frame(index: int = 1, ts: float = 10.0, *, kind: str = "jpeg") -> dict[str, Any]:
    mime, payload = ("image/jpeg", JPEG) if kind == "jpeg" else ("image/png", PNG)
    return {"dataUrl": f"data:{mime};base64,{payload}", "index": index, "ts": ts, "width": 32, "height": 18}


def event(kind: str = "fast_user", text: str = "观察桌面", *, ts: float = 1000.0, frames: list[dict[str, Any]] | None = None) -> dict[str, Any]:
    out: dict[str, Any] = {"kind": kind, "text": text, "ts": ts}
    if frames is not None:
        out["frames"] = frames
    return out


def append(session: str = "session-1", events: list[dict[str, Any]] | None = None) -> dict[str, Any]:
    return history.append_events(session, events or [event()])


@pytest.fixture(autouse=True)
def isolated(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv(history.HISTORY_DIR_ENV, str(tmp_path / "history"))
    monkeypatch.delenv(history.MAX_FRAMES_ENV, raising=False)
    monkeypatch.delenv(history.MAX_BYTES_ENV, raising=False)
    monkeypatch.delenv(history.MIN_KEEP_ENV, raising=False)


def test_append_and_recall_preserves_timeline_and_frames() -> None:
    result = history.append_events(
        "session-1",
        [
            event("fast_user", "打开设置", ts=1000.0, frames=[frame(3, 1000.2)]),
            event("fast_assistant", 'click 500 500', ts=1100.0),
            event("action_result", '{"status":"ok"}', ts=1200.0, frames=[frame(4, 1200.2)]),
            event("reflect_assistant", '{"task_completed":true}', ts=1300.0),
        ],
    )
    assert result == {"appended": 4, "lastId": 4}
    recall = history.recall_events("session-1", {"limit": 10, "maxFrames": 8})
    assert [item["id"] for item in recall["events"]] == [1, 2, 3, 4]
    assert recall["events"][0]["kind"] == "fast_user"
    assert [item["index"] for item in recall["frames"]] == [3, 4]
    assert recall["frames"][0]["dataUrl"].startswith("data:image/jpeg;base64,")
    assert base64.b64decode(recall["frames"][0]["dataUrl"].split(",", 1)[1]) == b"\xff\xd8\xff\xd9"
    assert "打开设置" in recall["text"] and 'click 500 500' in recall["text"]
    assert "seq=3" in recall["text"] and "seq=4" in recall["text"]
    root = Path(history.history_root()) / "session-1"
    assert (root / "events.jsonl").is_file() and (root / "history.txt").is_file()
    assert len(list((root / "frames").iterdir())) == 2
    assert "打开设置" in (root / "history.txt").read_text(encoding="utf-8")


def test_recall_filters_by_time_turn_seq_keyword_and_limit() -> None:
    history.append_events(
        "filters",
        [
            event("fast_user", "打开设置", ts=1000.0, frames=[frame(5, 1000.2)]),
            event("fast_assistant", "click 500 500", ts=2000.0, frames=[frame(6, 2000.2)]),
            event("reflect_assistant", "任务完成", ts=3000.0),
            event("fast_user", "打开设置并找到蓝牙", ts=4000.0, frames=[frame(7, 4000.2)]),
        ],
    )
    by_time = history.recall_events("filters", {"fromTs": 1500.0, "toTs": 3500.0})
    assert [item["id"] for item in by_time["events"]] == [2, 3]
    by_turn = history.recall_events("filters", {"fromTurn": 2, "toTurn": 3})
    assert [item["id"] for item in by_turn["events"]] == [2, 3]
    by_seq = history.recall_events("filters", {"fromSeq": 6, "toSeq": 7})
    assert [item["id"] for item in by_seq["events"]] == [2, 4]
    assert [item["index"] for item in by_seq["frames"]] == [6, 7]
    by_keyword = history.recall_events("filters", {"keyword": "蓝牙"})
    assert [item["id"] for item in by_keyword["events"]] == [4]
    limited = history.recall_events("filters", {"limit": 2})
    assert [item["id"] for item in limited["events"]] == [3, 4]
    assert history.recall_events("filters", {"maxFrames": 0})["frames"] == []


def test_recall_rejects_bad_queries_and_bad_session_ids() -> None:
    for query in ({"fromTs": 10, "toTs": 5}, {"fromSeq": 9, "toSeq": 2}, {"fromTurn": 4, "toTurn": 2}, {"limit": 0}, {"limit": 201}, {"maxFrames": 65}, {"keyword": "x" * 201}):
        with pytest.raises(ValueError):
            history.recall_events("q", query)
    for session in ("../escape", "a/b", "", ".hidden", "x" * 81, "a b"):
        with pytest.raises(ValueError):
            history.append_events(session, [event()])
    with pytest.raises(ValueError):
        history.append_events("ok", [])


def test_recall_empty_session_and_missing_frames() -> None:
    assert history.recall_events("absent", {}) == {"events": [], "frames": [], "text": ""}
    history.append_events("missing", [event(frames=[frame(1, 1.0)])])
    root = Path(history.history_root()) / "missing" / "frames"
    for file in root.iterdir():
        file.unlink()
    recall = history.recall_events("missing", {})
    assert [item["kind"] for item in recall["events"]] == ["fast_user"]
    assert recall["frames"] == []
    assert "seq=1" in recall["text"]


@pytest.mark.parametrize(
    "bad_frame",
    [
        {"dataUrl": "not-a-data-url", "index": 1, "ts": 1.0},
        {"dataUrl": "data:image/jpeg;base64,AAAA", "index": 1, "ts": 1.0},
        {"dataUrl": f"data:image/jpeg;base64,{JPEG}", "index": -1, "ts": 1.0},
        {"dataUrl": f"data:image/jpeg;base64,{JPEG}", "index": 1, "ts": float("nan")},
        {"dataUrl": f"data:image/png;base64,{JPEG}", "index": 1, "ts": 1.0},
    ],
)
def test_invalid_frames_rejected_before_any_write(bad_frame: dict[str, Any]) -> None:
    with pytest.raises(ValueError):
        history.append_events("bad-frame", [event(frames=[bad_frame])])
    assert not (Path(history.history_root()) / "bad-frame").exists()


def test_frame_retention_keeps_newest_and_events(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv(history.MAX_FRAMES_ENV, "2")
    monkeypatch.setenv(history.MIN_KEEP_ENV, "1")
    history.append_events(
        "retain",
        [event("fast_user", f"step {i}", ts=float(i), frames=[frame(i, float(i))]) for i in range(1, 5)],
    )
    frames = list((Path(history.history_root()) / "retain" / "frames").iterdir())
    assert len(frames) == 2
    recall = history.recall_events("retain", {"limit": 10, "maxFrames": 8})
    assert [item["id"] for item in recall["events"]] == [1, 2, 3, 4]
    assert [item["index"] for item in recall["frames"]] == [3, 4]


class Server:
    def __init__(self) -> None:
        self.methods: dict[str, Any] = {}

    def method(self, name: str) -> Any:
        def add(handler: Any) -> Any:
            self.methods[name] = handler
            return handler

        return add


def test_rpc_append_and_recall() -> None:
    server = Server()
    history_rpc.register(server, None)  # type: ignore[arg-type]
    assert set(server.methods) == {"automation.history.append", "automation.history.recall"}
    ack = server.methods["automation.history.append"](
        {"sessionId": "rpc-session", "events": [event(frames=[frame(2, 22.0)])]}
    )
    assert ack == {"appended": 1, "lastId": 1}
    recall = server.methods["automation.history.recall"](
        {"sessionId": "rpc-session", "query": {"fromSeq": 1, "toSeq": 3, "limit": 5, "maxFrames": 5}}
    )
    assert recall["events"][0]["id"] == 1
    assert recall["frames"][0]["index"] == 2
    with pytest.raises(ValueError):
        server.methods["automation.history.append"]({"sessionId": "rpc-session", "events": "bad"})
    with pytest.raises(ValueError):
        server.methods["automation.history.recall"]({"sessionId": "rpc-session", "query": {"fromTs": 9, "toTs": 1}})
    with pytest.raises(ValueError):
        server.methods["automation.history.recall"]({"sessionId": "rpc-session", "query": []})


def test_record_is_append_only_jsonl() -> None:
    history.append_events("journal", [event("fast_user", "一", ts=1.0)])
    history.append_events("journal", [event("fast_assistant", "二", ts=2.0)])
    lines = (Path(history.history_root()) / "journal" / "events.jsonl").read_text(encoding="utf-8").splitlines()
    assert [json.loads(line)["id"] for line in lines] == [1, 2]
    assert [json.loads(line)["text"] for line in lines] == ["一", "二"]
