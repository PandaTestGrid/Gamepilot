"""Persistent append-only timeline for single-mode automation sessions.

The live vision memory is a rolling window; this module keeps the raw timeline on
disk so the slow planner/verifier can recall actions and screenshots that were
already compacted out of that window. Writes are append-only and frames are
individually retained so a long session cannot grow without bound.
"""

from __future__ import annotations

import base64
import binascii
import contextlib
import json
import os
import re
import threading
import time
from dataclasses import dataclass, field
from datetime import datetime
from pathlib import Path
from typing import Any

from ..config import config_dir

HISTORY_DIR_ENV = "GAMEPILOT_HISTORY_DIR"
MAX_FRAMES_ENV = "GAMEPILOT_HISTORY_MAX_FRAMES"
MAX_BYTES_ENV = "GAMEPILOT_HISTORY_MAX_BYTES"
MIN_KEEP_ENV = "GAMEPILOT_HISTORY_MIN_KEEP"

DEFAULT_MAX_FRAMES = 4000
DEFAULT_MAX_BYTES = 1024 * 1024 * 1024
DEFAULT_MIN_KEEP = 64
MAX_EVENT_TEXT = 20_000
MAX_EVENTS_PER_APPEND = 64
MAX_FRAMES_PER_EVENT = 12
MAX_FRAME_BYTES = 8 * 1024 * 1024
MAX_RECALL_LIMIT = 200
DEFAULT_RECALL_LIMIT = 24
MAX_RECALL_FRAMES = 64
DEFAULT_RECALL_FRAMES = 8
RECALL_EVENT_CHARS = 600
RECALL_TEXT_CHARS = 16_000
MAX_KEYWORD_CHARS = 200

_SESSION_ID = re.compile(r"^[A-Za-z0-9][A-Za-z0-9_.-]{0,79}$")
_KIND = re.compile(r"^[a-z][a-z0-9_]{0,31}$")
_DATA_URL = re.compile(r"^data:(image/(?:jpeg|jpg|png));base64,([A-Za-z0-9+/=\s]+)$", re.IGNORECASE)
_EXT = {"image/jpeg": ".jpg", "image/jpg": ".jpg", "image/png": ".png"}
_MAGIC = {".jpg": b"\xff\xd8", ".png": b"\x89PNG\r\n\x1a\n"}

_LOCK = threading.RLock()
_SESSIONS: dict[str, _Session] = {}


@dataclass
class _FrameRef:
    path: Path
    size: int


@dataclass
class _Session:
    path: Path
    next_id: int = 1
    frames: list[_FrameRef] = field(default_factory=list)


def _env_int(name: str, default: int, minimum: int, maximum: int) -> int:
    raw = os.environ.get(name)
    if raw is None or not raw.strip():
        return default
    try:
        value = int(raw)
    except ValueError:
        return default
    return value if minimum <= value <= maximum else default


def _retention() -> tuple[int, int, int]:
    max_frames = _env_int(MAX_FRAMES_ENV, DEFAULT_MAX_FRAMES, 1, 100_000)
    max_bytes = _env_int(MAX_BYTES_ENV, DEFAULT_MAX_BYTES, 1024, 100 * 1024 * 1024 * 1024)
    min_keep = _env_int(MIN_KEEP_ENV, DEFAULT_MIN_KEEP, 1, max_frames)
    return max_frames, max_bytes, min_keep


def history_root() -> Path:
    override = os.environ.get(HISTORY_DIR_ENV)
    if override and override.strip():
        return Path(os.path.abspath(os.path.expanduser(override.strip())))
    return Path(config_dir()) / "automation-history"


def _session_dir(session_id: str) -> Path:
    if not isinstance(session_id, str) or not _SESSION_ID.match(session_id):
        raise ValueError("sessionId 无效")
    root = history_root().resolve()
    target = (root / session_id).resolve()
    if target.parent != root:
        raise ValueError("sessionId 越出历史目录")
    return target


def _validate_session_id(session_id: object) -> str:
    if not isinstance(session_id, str):
        raise ValueError("sessionId 无效")
    _session_dir(session_id)
    return session_id


def _iso(ts_ms: float) -> str:
    return datetime.fromtimestamp(ts_ms / 1000.0).astimezone().isoformat(timespec="milliseconds")


def _number(value: object, label: str, *, integer: bool = False, minimum: float = 0.0) -> int | float:
    if isinstance(value, bool) or not isinstance(value, (int, float)):
        raise ValueError(f"{label} 必须为数字")
    if integer and not isinstance(value, int):
        raise ValueError(f"{label} 必须为整数")
    if value != value or value in (float("inf"), float("-inf")) or value < minimum:
        raise ValueError(f"{label} 超出有效范围")
    return int(value) if integer else float(value)


def _frame_payload(frame: object) -> dict[str, Any]:
    if not isinstance(frame, dict):
        raise ValueError("frame 必须是对象")
    data_url = frame.get("dataUrl")
    if not isinstance(data_url, str):
        raise ValueError("frame.dataUrl 必须是字符串")
    match = _DATA_URL.match(data_url.strip())
    if not match:
        raise ValueError("frame.dataUrl 必须是 JPEG/PNG base64 数据")
    mime = match.group(1).lower()
    try:
        raw = base64.b64decode("".join(match.group(2).split()), validate=True)
    except (binascii.Error, ValueError) as exc:
        raise ValueError("frame.dataUrl 不是合法 Base64") from exc
    if not raw or len(raw) > MAX_FRAME_BYTES:
        raise ValueError("frame 图片为空或过大")
    ext = _EXT[mime]
    if not raw.startswith(_MAGIC[ext]):
        raise ValueError("frame 图片格式与声明不符")
    index = _number(frame.get("index", 0), "frame.index", integer=True, minimum=0)
    ts = _number(frame.get("ts", time.time()), "frame.ts")
    width = frame.get("width")
    height = frame.get("height")
    meta: dict[str, Any] = {"index": int(index), "ts": float(ts)}
    if width is not None:
        meta["width"] = int(_number(width, "frame.width", integer=True, minimum=1))
    if height is not None:
        meta["height"] = int(_number(height, "frame.height", integer=True, minimum=1))
    return {"raw": raw, "ext": ext, **meta}


def _event_payload(event: object, now_ms: float) -> dict[str, Any]:
    if not isinstance(event, dict):
        raise ValueError("event 必须是对象")
    kind = event.get("kind")
    if not isinstance(kind, str) or not _KIND.match(kind):
        raise ValueError("event.kind 无效")
    text = event.get("text", "")
    if not isinstance(text, str) or len(text) > MAX_EVENT_TEXT:
        raise ValueError("event.text 无效或过长")
    ts = now_ms if event.get("ts") is None else _number(event.get("ts"), "event.ts")
    frames = event.get("frames") or []
    if not isinstance(frames, list) or len(frames) > MAX_FRAMES_PER_EVENT:
        raise ValueError("event.frames 过多或格式错误")
    parsed_frames = []
    for position, frame in enumerate(frames):
        payload = _frame_payload(frame)
        payload["position"] = position
        parsed_frames.append(payload)
    return {"kind": kind, "text": text, "ts": float(ts), "frames": parsed_frames}


def _load_session(session_id: str) -> _Session:
    path = _session_dir(session_id)
    key = str(path)
    cached = _SESSIONS.get(key)
    if cached is not None:
        return cached
    session = _Session(path=path)
    events_path = path / "events.jsonl"
    if events_path.is_file():
        with events_path.open(encoding="utf-8") as handle:
            for line in handle:
                line = line.strip()
                if not line:
                    continue
                try:
                    item = json.loads(line)
                except ValueError:
                    continue
                if isinstance(item, dict) and isinstance(item.get("id"), int):
                    session.next_id = max(session.next_id, item["id"] + 1)
    frames_dir = path / "frames"
    if frames_dir.is_dir():
        for file in sorted(frames_dir.iterdir()):
            if file.is_file():
                try:
                    session.frames.append(_FrameRef(path=file, size=file.stat().st_size))
                except OSError:
                    continue
    _SESSIONS[key] = session
    return session


def _prune_frames(session: _Session) -> None:
    max_frames, max_bytes, min_keep = _retention()
    keep_floor = min(min_keep, max_frames)
    total = sum(item.size for item in session.frames)
    while len(session.frames) > keep_floor and (len(session.frames) > max_frames or total > max_bytes):
        removed = session.frames.pop(0)
        total -= removed.size
        with contextlib.suppress(OSError):
            removed.path.unlink()


def _write_frame(session: _Session, event_id: int, payload: dict[str, Any]) -> dict[str, Any]:
    frames_dir = session.path / "frames"
    frames_dir.mkdir(parents=True, exist_ok=True)
    stamp = round(payload["ts"] * 1000)
    name = f"{event_id:06d}_{payload['position']:02d}_{payload['index']}_{stamp}{payload['ext']}"
    path = frames_dir / name
    path.write_bytes(payload["raw"])
    session.frames.append(_FrameRef(path=path, size=len(payload["raw"])))
    meta: dict[str, Any] = {"file": f"frames/{name}", "index": payload["index"], "ts": payload["ts"]}
    if "width" in payload:
        meta["width"] = payload["width"]
    if "height" in payload:
        meta["height"] = payload["height"]
    return meta


def _append_line(path: Path, line: str) -> None:
    with path.open("a", encoding="utf-8", newline="") as handle:
        handle.write(line + "\n")


def append_events(session_id: str, events: object, *, now_ms: float | None = None) -> dict[str, Any]:
    """Append validated timeline events and their frames. Never mutates old events."""
    _validate_session_id(session_id)
    if not isinstance(events, list) or not events:
        raise ValueError("events 必须是非空数组")
    if len(events) > MAX_EVENTS_PER_APPEND:
        raise ValueError("events 一次最多 64 条")
    stamp = time.time() * 1000.0 if now_ms is None else float(now_ms)
    parsed = [_event_payload(event, stamp) for event in events]
    with _LOCK:
        session = _load_session(session_id)
        session.path.mkdir(parents=True, exist_ok=True)
        events_path = session.path / "events.jsonl"
        history_path = session.path / "history.txt"
        last_id = session.next_id - 1
        for event in parsed:
            event_id = session.next_id
            session.next_id += 1
            frames = [_write_frame(session, event_id, frame) for frame in event["frames"]]
            record = {"id": event_id, "kind": event["kind"], "text": event["text"], "ts": event["ts"], "frames": frames}
            _append_line(events_path, json.dumps(record, ensure_ascii=False, separators=(",", ":")))
            frame_note = ""
            if frames:
                frame_note = " [画面 " + ", ".join(f"seq={item['index']}@{item['ts']}" for item in frames) + "]"
            line = f"[{_iso(event['ts'])}] [{event['kind']}] {event['text'].replace(chr(10), ' ')}{frame_note}"
            _append_line(history_path, line)
            last_id = event_id
        _prune_frames(session)
        return {"appended": len(parsed), "lastId": last_id}


def _recall_query(query: object) -> dict[str, Any]:
    if query is None:
        query = {}
    if not isinstance(query, dict):
        raise ValueError("query 必须是对象")
    out: dict[str, Any] = {}
    ranges = (
        ("fromTs", "toTs", "时间"),
        ("fromSeq", "toSeq", "帧号"),
        ("fromTurn", "toTurn", "轮次"),
    )
    for lower, upper, label in ranges:
        if query.get(lower) is not None:
            out[lower] = _number(query[lower], lower, integer=lower != "fromTs")
        if query.get(upper) is not None:
            out[upper] = _number(query[upper], upper, integer=upper != "toTs")
        if lower in out and upper in out and out[lower] > out[upper]:
            raise ValueError(f"{label}范围倒置")
    keyword = query.get("keyword")
    if keyword is not None:
        if not isinstance(keyword, str) or len(keyword) > MAX_KEYWORD_CHARS:
            raise ValueError("keyword 无效或过长")
        if keyword.strip():
            out["keyword"] = keyword.lower()
    limit = query.get("limit", DEFAULT_RECALL_LIMIT)
    out["limit"] = int(_number(limit, "limit", integer=True, minimum=1))
    if out["limit"] > MAX_RECALL_LIMIT:
        raise ValueError("limit 超出上限")
    max_frames = query.get("maxFrames", DEFAULT_RECALL_FRAMES)
    out["maxFrames"] = int(_number(max_frames, "maxFrames", integer=True, minimum=0))
    if out["maxFrames"] > MAX_RECALL_FRAMES:
        raise ValueError("maxFrames 超出上限")
    return out


def _frame_matches(frame: dict[str, Any], query: dict[str, Any]) -> bool:
    if "fromSeq" in query and frame.get("index", -1) < query["fromSeq"]:
        return False
    return not ("toSeq" in query and frame.get("index", -1) > query["toSeq"])


def _event_matches(event: dict[str, Any], query: dict[str, Any]) -> bool:
    event_id = event.get("id")
    if not isinstance(event_id, int):
        return False
    ts = event.get("ts")
    if not isinstance(ts, (int, float)):
        return False
    if "fromTs" in query and ts < query["fromTs"]:
        return False
    if "toTs" in query and ts > query["toTs"]:
        return False
    if "fromTurn" in query and event_id < query["fromTurn"]:
        return False
    if "toTurn" in query and event_id > query["toTurn"]:
        return False
    text = event.get("text")
    if "keyword" in query and query["keyword"] not in (text if isinstance(text, str) else "").lower():
        return False
    if "fromSeq" in query or "toSeq" in query:
        frames = event.get("frames")
        return isinstance(frames, list) and any(
            isinstance(frame, dict) and _frame_matches(frame, query) for frame in frames
        )
    return True


def _read_events(session: _Session) -> list[dict[str, Any]]:
    events_path = session.path / "events.jsonl"
    if not events_path.is_file():
        return []
    events: list[dict[str, Any]] = []
    with events_path.open(encoding="utf-8") as handle:
        for line in handle:
            line = line.strip()
            if not line:
                continue
            try:
                item = json.loads(line)
            except ValueError:
                continue
            if isinstance(item, dict) and isinstance(item.get("id"), int):
                events.append(item)
    return events


def _frame_data_url(path: Path) -> str:
    raw = path.read_bytes()
    suffix = path.suffix.lower()
    mime = "image/png" if suffix == ".png" else "image/jpeg"
    return f"data:{mime};base64,{base64.b64encode(raw).decode('ascii')}"


def _recall_text(events: list[dict[str, Any]]) -> str:
    lines: list[str] = []
    for event in events:
        text = event.get("text") if isinstance(event.get("text"), str) else ""
        text = text.replace("\n", " ").strip()
        if len(text) > RECALL_EVENT_CHARS:
            text = text[: RECALL_EVENT_CHARS - 1] + "…"
        frames = event.get("frames") if isinstance(event.get("frames"), list) else []
        seqs = [str(frame.get("index")) for frame in frames if isinstance(frame, dict)]
        frame_note = f" [画面 seq={','.join(seqs)}]" if seqs else ""
        lines.append(f"[{_iso(float(event.get('ts', 0.0)))}] [{event.get('kind', 'event')}] {text}{frame_note}")
    kept: list[str] = []
    used = 0
    for line in reversed(lines):
        cost = len(line) + 1
        if used + cost > RECALL_TEXT_CHARS:
            if not kept:
                kept.append(line[-RECALL_TEXT_CHARS:])
            break
        kept.append(line)
        used += cost
    kept.reverse()
    return "\n".join(kept)


def recall_events(session_id: str, query: object = None) -> dict[str, Any]:
    """Read-only recall over persisted events and their stored screenshots."""
    _validate_session_id(session_id)
    parsed = _recall_query(query)
    with _LOCK:
        session = _load_session(session_id)
        events = [event for event in _read_events(session) if _event_matches(event, parsed)]
        selected = events[-parsed["limit"] :]
        frame_items: list[tuple[dict[str, Any], Path]] = []
        out_events: list[dict[str, Any]] = []
        for event in selected:
            metadata: list[dict[str, Any]] = []
            for frame in event.get("frames") or []:
                if not isinstance(frame, dict) or not _frame_matches(frame, parsed):
                    continue
                relative = frame.get("file")
                if not isinstance(relative, str):
                    continue
                path = (session.path / relative).resolve()
                if path.parent != (session.path / "frames").resolve():
                    continue
                metadata.append({key: frame[key] for key in ("index", "ts", "width", "height") if key in frame})
                if path.is_file():
                    frame_items.append(({"dataUrl": "", "index": frame.get("index", 0), "ts": frame.get("ts", 0.0),
                                         **({k: frame[k] for k in ("width", "height") if k in frame})}, path))
            out_events.append({key: event[key] for key in ("id", "kind", "text", "ts") if key in event} | {"frames": metadata})
        wanted = parsed["maxFrames"]
        chosen = frame_items[-wanted:] if wanted else []
        frames: list[dict[str, Any]] = []
        for frame, path in chosen:
            try:
                frames.append({**frame, "dataUrl": _frame_data_url(path)})
            except OSError:
                continue
        return {"events": out_events, "frames": frames, "text": _recall_text(selected) if selected else ""}
