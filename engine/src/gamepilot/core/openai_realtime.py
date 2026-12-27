"""OpenAI Realtime WebSocket transport (GA gpt-realtime and legacy preview schemas)."""

from __future__ import annotations

import asyncio
import base64
import contextlib
import json
import logging
import re
import struct
import sys
import threading
import uuid
from array import array
from collections import deque
from collections.abc import Callable
from typing import TYPE_CHECKING, Any
from urllib.parse import parse_qsl, urlencode, urlsplit, urlunsplit

from websockets.asyncio.client import connect as websocket_connect

from .live_tap import tap_arguments

if TYPE_CHECKING:
    from .live_video import LiveVideoConfig

logger = logging.getLogger("gamepilot.openai_realtime")
EventSink = Callable[[dict[str, Any]], None]

_INPUT_RATE = 16_000
_OUTPUT_RATE = 24_000
_MAX_FRAME_BYTES = 8 * 1_048_576
_LEGACY_MODEL = re.compile(r"gpt-4o(?:-mini)?-realtime", re.IGNORECASE)
_AUDIO_DELTAS = frozenset({"response.audio.delta", "response.output_audio.delta"})
_TEXT_DELTAS = frozenset({
    "response.audio_transcript.delta",
    "response.output_audio_transcript.delta",
    "response.text.delta",
    "response.output_text.delta",
})
_IGNORED_ERRORS = ("cancel", "no active response", "response_cancel_not_active")


def is_openai_realtime(base_url: str, model: str = "") -> bool:
    """Route OpenAI's own host and custom gateways that expose a GPT realtime model."""
    text = (base_url or "").strip()
    if not text:
        return False
    try:
        host = (urlsplit(text).hostname or "").lower()
    except ValueError:
        return False
    if not host:
        return False
    if host == "generativelanguage.googleapis.com" or host == "api.modelbest.cn" or host.endswith(".modelbest.cn"):
        return False
    if host == "api.openai.com" or host.endswith(".openai.com"):
        return True
    lowered = (model or "").lower()
    return "realtime" in lowered and ("gpt" in lowered or "openai" in lowered)


def uses_legacy_schema(model: str) -> bool:
    """Preview `gpt-4o-realtime` models still use root modalities/audio formats and the beta header."""
    return bool(_LEGACY_MODEL.search((model or "").strip()))


def build_openai_realtime_url(base_url: str, model: str) -> str:
    parsed = urlsplit((base_url or "").strip())
    if parsed.scheme not in {"http", "https", "ws", "wss"} or not parsed.hostname:
        raise ValueError("OpenAI Realtime Base URL 必须是 http(s) 或 ws(s) 地址")
    scheme = "wss" if parsed.scheme in {"https", "wss"} else "ws"
    path = parsed.path.rstrip("/")
    if not path:
        path = "/v1/realtime"
    elif not path.endswith("/realtime"):
        path = f"{path}/realtime"
    query = [(key, value) for key, value in parse_qsl(parsed.query, keep_blank_values=True) if key != "model"]
    if model.strip():
        query.append(("model", model.strip()))
    return urlunsplit((scheme, parsed.netloc, path, urlencode(query), ""))


def openai_headers(model: str, api_key: str) -> dict[str, str]:
    headers = {"Authorization": f"Bearer {api_key.strip()}"}
    if uses_legacy_schema(model):
        headers["OpenAI-Beta"] = "realtime=v1"
    return headers


def openai_tools(tools: list[dict[str, Any]]) -> list[dict[str, Any]]:
    """OpenAI Realtime declares function tools flat; Chat Completions nests them under `function`."""
    result: list[dict[str, Any]] = []
    for tool in tools:
        if not isinstance(tool, dict) or tool.get("type") != "function":
            continue
        function = tool.get("function")
        if not isinstance(function, dict):
            continue
        name = function.get("name")
        if not isinstance(name, str) or not name:
            continue
        flat: dict[str, Any] = {"type": "function", "name": name}
        if isinstance(function.get("description"), str):
            flat["description"] = function["description"]
        if isinstance(function.get("parameters"), dict):
            flat["parameters"] = function["parameters"]
        result.append(flat)
    return result


def openai_session_update(config: LiveVideoConfig) -> dict[str, Any]:
    from .live_video import _session_tools

    tools = openai_tools(_session_tools(config))
    turn_detection = {
        "type": "server_vad",
        "threshold": 0.5,
        "prefix_padding_ms": 300,
        "silence_duration_ms": 500,
    }
    if uses_legacy_schema(config.model):
        session: dict[str, Any] = {
            "modalities": ["audio"],
            "instructions": config.system_prompt,
            "input_audio_format": "pcm16",
            "output_audio_format": "pcm16",
            "turn_detection": turn_detection,
            "tools": tools,
            "tool_choice": "auto",
        }
    else:
        session = {
            "type": "realtime",
            "instructions": config.system_prompt,
            "output_modalities": ["audio"],
            "audio": {
                "input": {
                    "format": {"type": "audio/pcm", "rate": _OUTPUT_RATE},
                    "turn_detection": turn_detection,
                },
                "output": {
                    "format": {"type": "audio/pcm", "rate": _OUTPUT_RATE},
                    "voice": "alloy",
                },
            },
            "tools": tools,
            "tool_choice": "auto",
        }
    return {"type": "session.update", "session": session}


def openai_audio_append(pcm16: bytes) -> dict[str, Any]:
    return {"type": "input_audio_buffer.append", "audio": base64.b64encode(pcm16).decode("ascii")}


def openai_response_create() -> dict[str, Any]:
    return {"type": "response.create"}


def openai_user_message(content: str, frame_base64: str | None) -> dict[str, Any]:
    parts: list[dict[str, Any]] = []
    if frame_base64:
        parts.append({"type": "input_image", "image_url": f"data:image/jpeg;base64,{frame_base64}"})
    parts.append({"type": "input_text", "text": content})
    return {
        "type": "conversation.item.create",
        "item": {"type": "message", "role": "user", "content": parts},
    }


def openai_tool_output(call_id: str, content: str) -> dict[str, Any]:
    return {
        "type": "conversation.item.create",
        "item": {"type": "function_call_output", "call_id": call_id, "output": content},
    }


def resample_16k_float32le_to_24k_pcm16(pcm: bytes) -> bytes:
    """The desktop microphone is 16 kHz float32; OpenAI Realtime PCM input and output are 24 kHz."""
    usable = len(pcm) - (len(pcm) % 4)
    if usable <= 0:
        return b""
    samples = array("f")
    samples.frombytes(pcm[:usable])
    if sys.byteorder != "little":
        samples.byteswap()
    source = len(samples)
    target = max(1, round(source * _OUTPUT_RATE / _INPUT_RATE))
    result = bytearray(target * 2)
    for index in range(target):
        position = index * source / target
        low = int(position)
        high = min(low + 1, source - 1)
        fraction = position - low
        value = samples[low] + (samples[high] - samples[low]) * fraction
        clamped = -1.0 if value < -1.0 else 1.0 if value > 1.0 else value
        struct.pack_into("<h", result, index * 2, round(clamped * 32767.0))
    return bytes(result)


def friendly_openai_error(message: str) -> str:
    """Translate common OpenAI Realtime failures into a short, actionable Chinese message."""
    text = (message or "").strip()
    lowered = text.lower()
    if any(token in lowered for token in ("input_image", "image input", "image_url")) and any(
        token in lowered for token in ("invalid", "unsupported", "not supported", "unknown", "not allowed")
    ):
        return "当前 OpenAI Realtime 模型不支持画面输入，请换用支持图像输入的实时模型"
    if any(token in lowered for token in ("invalid api key", "incorrect api key", "invalid_api_key", "unauthorized", "authentication", "401")):
        return "OpenAI Realtime 鉴权失败：API Key 无效或无权限"
    if any(token in lowered for token in ("insufficient quota", "quota", "billing", "rate limit", "too many requests", "429")):
        return "OpenAI Realtime 配额不足或请求过于频繁，请检查额度后重试"
    if any(token in lowered for token in ("model_not_found", "model not found", "does not exist", "not supported", "unsupported model", "404")):
        return "OpenAI Realtime 模型不可用：请检查模型名与账号权限"
    if any(token in lowered for token in ("timeout", "timed out")):
        return "OpenAI Realtime 连接超时，请检查网络后重试"
    if any(token in lowered for token in ("getaddrinfo", "name or service not known", "connection refused", "connection reset", "network", "ssl", "certificate", "proxy", "websocket")):
        return "OpenAI Realtime 网络连接失败，请检查网络或代理后重试"
    if any(token in lowered for token in ("service unavailable", "503", "internal error")):
        return "OpenAI Realtime 服务暂时不可用，请稍后重试"
    if any("\u4e00" <= char <= "\u9fff" for char in text):
        return text
    return "OpenAI Realtime 服务返回错误，请稍后重试"


def _event_error(event: dict[str, Any]) -> tuple[str, str]:
    error = event.get("error")
    if isinstance(error, dict):
        code = error.get("code") or error.get("type") or "openai_realtime_error"
        message = error.get("message") or code
        return str(code), str(message)
    message = event.get("message") or "OpenAI Realtime 服务出错"
    return "openai_realtime_error", str(message)


def _response_id(event: dict[str, Any]) -> str | None:
    rid = event.get("response_id")
    if isinstance(rid, str) and rid:
        return rid
    response = event.get("response")
    if isinstance(response, dict):
        nested = response.get("id")
        if isinstance(nested, str) and nested:
            return nested
    return None


class OpenAIRealtimeSession:
    def __init__(
        self,
        config: LiveVideoConfig,
        emit: EventSink,
        *,
        session_id: str | None = None,
        on_terminal: Callable[[str], None] | None = None,
    ) -> None:
        self.id = session_id or uuid.uuid4().hex
        self.config = config
        self._emit_raw = emit
        self._on_terminal = on_terminal
        self._ready = threading.Event()
        self._start_error: BaseException | None = None
        self._thread: threading.Thread | None = None
        self._loop: asyncio.AbstractEventLoop | None = None
        self._socket: Any = None
        self._closing = False
        self._suppress_output = threading.Event()
        self._active_response_id: str | None = None
        self._cancelled: set[str] = set()
        self._drop_until_next_response = False
        self._latest_frame: bytes = b""
        self._remote_session_id = ""
        self._ready_timer: asyncio.TimerHandle | None = None
        self._tool_lock = threading.Lock()
        self._tool_names: dict[str, str] = {}
        self._handled_calls: deque[str] = deque(maxlen=200)
        self._pending_calls: dict[str, dict[str, Any]] = {}

    def emit(self, payload: dict[str, Any]) -> None:
        outgoing = {"sessionId": self.id, **payload}
        try:
            self._emit_raw(outgoing)
        except Exception:
            logger.exception("OpenAI Realtime 事件推送失败")
        finally:
            if self._on_terminal is not None and payload.get("type") in {"closed", "error"}:
                self._on_terminal(self.id)

    def _safe_error(self, error: BaseException) -> str:
        message = friendly_openai_error(str(error)) if str(error) else "OpenAI Realtime 服务出错"
        key = self.config.api_key.strip()
        return message.replace(key, "<redacted>") if key else message

    def _mark_ready(self) -> None:
        if self._closing or self._ready.is_set():
            return
        self._ready.set()
        self.emit({"type": "ready", "remoteSessionId": self._remote_session_id})
        logger.info("OpenAI Realtime 会话已就绪 model=%s", self.config.model)

    def start(self, *, timeout: float = 35.0) -> None:
        if self._thread is not None:
            raise RuntimeError("OpenAI Realtime 会话已经启动")
        self._thread = threading.Thread(target=self._thread_main, name=f"openai-realtime-{self.id[:8]}", daemon=True)
        self._thread.start()
        if not self._ready.wait(timeout):
            self.stop(reason="connect_timeout")
            raise RuntimeError("连接 OpenAI Realtime 超时")
        if self._start_error is not None:
            raise RuntimeError(f"OpenAI Realtime 连接失败：{self._safe_error(self._start_error)}") from self._start_error

    def _thread_main(self) -> None:
        try:
            asyncio.run(self._main())
        except BaseException as exc:
            message = self._safe_error(exc)
            logger.error("OpenAI Realtime 线程异常: %s", message)
            if not self._ready.is_set():
                self._start_error = RuntimeError(message)
                self._ready.set()
            elif not self._closing:
                self.emit({"type": "error", "code": "worker_failed", "message": message})

    def _response_live(self, event: dict[str, Any]) -> bool:
        if self._suppress_output.is_set() or self._drop_until_next_response:
            return False
        rid = _response_id(event)
        if rid is not None:
            if rid in self._cancelled:
                return False
            if self._active_response_id is not None and rid != self._active_response_id:
                return False
        return True

    async def _main(self) -> None:
        remote_closed = False
        try:
            token = self.config.api_key.strip()
            if not token:
                raise ValueError("OpenAI API Key 不能为空")
            url = build_openai_realtime_url(self.config.base_url, self.config.model)
            headers = openai_headers(self.config.model, token)
            logger.info(
                "OpenAI Realtime 连接 model=%s url=%s schema=%s",
                self.config.model, url, "legacy" if uses_legacy_schema(self.config.model) else "ga",
            )
            async with websocket_connect(
                url,
                additional_headers=headers,
                open_timeout=30.0,
                close_timeout=5.0,
                ping_interval=20.0,
                ping_timeout=20.0,
                max_size=128 * 1024 * 1024,
            ) as socket:
                self._socket = socket
                self._loop = asyncio.get_running_loop()
                await socket.send(json.dumps(openai_session_update(self.config), ensure_ascii=False))
                async for raw in socket:
                    try:
                        event = json.loads(raw)
                    except (TypeError, UnicodeDecodeError, json.JSONDecodeError):
                        continue
                    if not isinstance(event, dict):
                        continue
                    event_type = str(event.get("type") or "")
                    if not self._ready.is_set():
                        if event_type == "session.updated":
                            self._mark_ready()
                            continue
                        if event_type == "session.created":
                            session = event.get("session")
                            if isinstance(session, dict) and isinstance(session.get("id"), str):
                                self._remote_session_id = session["id"]
                            if self._ready_timer is None:
                                self._ready_timer = self._loop.call_later(0.25, self._mark_ready)
                            continue
                        if event_type == "error":
                            _code, message = _event_error(event)
                            raise RuntimeError(friendly_openai_error(message))
                        continue
                    if await self._handle_event(socket, event):
                        remote_closed = True
                        break
        except BaseException as exc:
            if not self._ready.is_set():
                self._start_error = RuntimeError(self._safe_error(exc))
                self._ready.set()
            elif not self._closing and not remote_closed:
                self.emit({"type": "error", "code": "stream_failed", "message": self._safe_error(exc)})
        finally:
            self._socket = None
            if self._ready_timer is not None:
                self._ready_timer.cancel()
                self._ready_timer = None
            if not self._ready.is_set():
                self._start_error = RuntimeError("OpenAI Realtime 会话在创建前关闭")
                self._ready.set()
            if not self._closing and not remote_closed:
                self.emit({"type": "closed"})

    async def _handle_event(self, socket: Any, event: dict[str, Any]) -> bool:
        event_type = str(event.get("type") or "")
        if event_type == "response.created":
            response = event.get("response")
            rid = response.get("id") if isinstance(response, dict) else None
            if isinstance(rid, str) and rid:
                self._active_response_id = rid
                self._cancelled.discard(rid)
            self._suppress_output.clear()
            self._drop_until_next_response = False
            return False
        if event_type == "input_audio_buffer.speech_started":
            active = self._active_response_id
            if active is not None and active not in self._cancelled:
                self._cancelled.add(active)
                self._suppress_output.set()
            self.emit({"type": "interrupted"})
            await self._attach_frame_for_speech(socket)
            return False
        if event_type in {"response.done", "response.cancelled"}:
            rid = _response_id(event)
            if rid is not None and rid in self._cancelled:
                self._cancelled.discard(rid)
                if self._active_response_id == rid:
                    self._active_response_id = None
                return False
            if rid is not None and self._active_response_id is not None and rid != self._active_response_id:
                return False
            if self._suppress_output.is_set():
                self._suppress_output.clear()
                self._drop_until_next_response = False
                if rid is not None and self._active_response_id == rid:
                    self._active_response_id = None
                return False
            if rid is not None and self._active_response_id == rid:
                self._active_response_id = None
            self._drop_until_next_response = False
            response = event.get("response")
            if isinstance(response, dict):
                await self._flush_calls(socket, response)
            self.emit({"type": "turn_completed"})
            return False
        if event_type == "error":
            code, message = _event_error(event)
            lowered = message.lower()
            if any(token in lowered for token in _IGNORED_ERRORS):
                return False
            self.emit({"type": "error", "code": code, "message": friendly_openai_error(message)})
            return True
        if event_type in {"session.created", "session.updated", "input_audio_buffer.speech_stopped", "input_audio_buffer.committed"}:
            return False
        if event_type in _AUDIO_DELTAS:
            if not self._response_live(event):
                return False
            delta = event.get("delta")
            if isinstance(delta, str) and delta:
                self.emit({"type": "audio", "audioBase64": delta, "sampleRate": _OUTPUT_RATE, "encoding": "pcm16le"})
            return False
        if event_type in _TEXT_DELTAS:
            if not self._response_live(event):
                return False
            delta = event.get("delta")
            if isinstance(delta, str) and delta:
                self.emit({"type": "text", "text": delta, "endOfTurn": False})
            return False
        if event_type == "response.output_item.added":
            if not self._response_live(event):
                return False
            self._remember_call(event.get("item"), event)
            return False
        if event_type == "response.function_call_arguments.delta":
            if not self._response_live(event):
                return False
            self._append_arguments(event)
            return False
        if event_type == "response.function_call_arguments.done":
            if not self._response_live(event):
                return False
            await self._finish_arguments(socket, event)
            return False
        if event_type == "response.output_item.done":
            if not self._response_live(event):
                return False
            await self._finish_item(socket, event)
            return False
        return False

    async def _attach_frame_for_speech(self, socket: Any) -> None:
        frame = self._latest_frame
        if not frame:
            return
        encoded = base64.b64encode(frame).decode("ascii")
        await socket.send(json.dumps(openai_user_message("[实时画面]", encoded), ensure_ascii=False))

    def _pending_key(self, event: dict[str, Any], item: dict[str, Any] | None = None) -> str:
        candidates = [
            item.get("id") if isinstance(item, dict) else None,
            event.get("item_id"),
            item.get("call_id") if isinstance(item, dict) else None,
            event.get("call_id"),
        ]
        for value in candidates:
            if isinstance(value, str) and value:
                return value
        key = f"call-{uuid.uuid4().hex}"
        if isinstance(item, dict):
            item.setdefault("id", key)
        return key

    def _remember_call(self, item: Any, event: dict[str, Any]) -> None:
        if not isinstance(item, dict) or item.get("type") != "function_call":
            return
        key = self._pending_key(event, item)
        call_id = item.get("call_id") if isinstance(item.get("call_id"), str) and item["call_id"] else key
        record = self._pending_calls.get(key, {"arguments": "", "emitted": False})
        record.update({
            "call_id": call_id,
            "name": item.get("name") if isinstance(item.get("name"), str) else record.get("name", ""),
            "arguments": item.get("arguments") if isinstance(item.get("arguments"), str) else record.get("arguments", ""),
        })
        self._pending_calls[key] = record

    def _append_arguments(self, event: dict[str, Any]) -> None:
        key = self._pending_key(event)
        record = self._pending_calls.setdefault(key, {"call_id": event.get("call_id") or key, "name": "", "arguments": "", "emitted": False})
        delta = event.get("delta")
        if isinstance(delta, str):
            record["arguments"] = str(record.get("arguments") or "") + delta
        if isinstance(event.get("call_id"), str) and event["call_id"]:
            record["call_id"] = event["call_id"]
        if isinstance(event.get("name"), str) and event["name"]:
            record["name"] = event["name"]

    async def _finish_arguments(self, socket: Any, event: dict[str, Any]) -> None:
        key = self._pending_key(event)
        record = self._pending_calls.setdefault(key, {"call_id": event.get("call_id") or key, "name": "", "arguments": "", "emitted": False})
        if isinstance(event.get("arguments"), str):
            record["arguments"] = event["arguments"]
        if isinstance(event.get("call_id"), str) and event["call_id"]:
            record["call_id"] = event["call_id"]
        if isinstance(event.get("name"), str) and event["name"]:
            record["name"] = event["name"]
        if not record.get("emitted") and record.get("name"):
            await self._emit_tool_call(socket, record)
            record["emitted"] = True

    async def _finish_item(self, socket: Any, event: dict[str, Any]) -> None:
        item = event.get("item")
        if not isinstance(item, dict) or item.get("type") != "function_call":
            return
        self._remember_call(item, event)
        key = self._pending_key(event, item)
        record = self._pending_calls.get(key)
        if record is not None and not record.get("emitted"):
            await self._emit_tool_call(socket, record)
            record["emitted"] = True

    async def _flush_calls(self, socket: Any, response: dict[str, Any]) -> None:
        output = response.get("output")
        if not isinstance(output, list):
            return
        for item in output:
            if not isinstance(item, dict) or item.get("type") != "function_call":
                continue
            key = self._pending_key({}, item)
            record = self._pending_calls.get(key)
            if record is None:
                call_id = item.get("call_id") if isinstance(item.get("call_id"), str) and item["call_id"] else key
                record = {
                    "call_id": call_id,
                    "name": item.get("name") if isinstance(item.get("name"), str) else "",
                    "arguments": item.get("arguments") if isinstance(item.get("arguments"), str) else "",
                    "emitted": False,
                }
                self._pending_calls[key] = record
            if not record.get("emitted") and record.get("name"):
                await self._emit_tool_call(socket, record)
                record["emitted"] = True

    async def _emit_tool_call(self, socket: Any, record: dict[str, Any]) -> None:
        call_id = str(record.get("call_id") or "")
        name = str(record.get("name") or "")
        if not call_id or not name:
            return
        with self._tool_lock:
            if call_id in self._handled_calls:
                return
            self._handled_calls.append(call_id)
        raw = record.get("arguments")
        if not isinstance(raw, str):
            raw = json.dumps(raw or {}, ensure_ascii=False)
        error = ""
        parsed: Any = {}
        try:
            parsed = json.loads(raw) if raw.strip() else {}
            if not isinstance(parsed, dict):
                raise ValueError("工具参数必须是 JSON 对象")
            if name == "tap_screen":
                parsed = tap_arguments(parsed)
        except (json.JSONDecodeError, ValueError) as exc:
            error = str(exc) or "工具参数无效"
        if error:
            self.emit({"type": "tool_error", "toolCallId": call_id, "toolName": name, "message": error})
            await self._send_tool_output(
                socket,
                call_id,
                json.dumps({"status": "error", "sent": False, "message": error}, ensure_ascii=False),
                auto_response=not self.config.dual_brain,
            )
            return
        arguments = json.dumps(parsed, ensure_ascii=False, separators=(",", ":"))
        with self._tool_lock:
            self._tool_names[call_id] = name
        self.emit({"type": "tool_call", "toolCallId": call_id, "toolName": name, "arguments": arguments})

    async def _send_tool_output(self, socket: Any, call_id: str, content: str, *, auto_response: bool) -> None:
        await socket.send(json.dumps(openai_tool_output(call_id, content), ensure_ascii=False))
        if auto_response:
            await socket.send(json.dumps(openai_response_create()))

    async def _cancel_active(self, socket: Any) -> None:
        active = self._active_response_id
        if active is None or active in self._cancelled:
            return
        self._cancelled.add(active)
        with contextlib.suppress(Exception):
            await socket.send(json.dumps({"type": "response.cancel"}))

    async def _send_user_content(self, content: str, frame: str | None, *, trigger: bool) -> None:
        socket = self._socket
        if socket is None or self._closing:
            raise RuntimeError("OpenAI Realtime 会话未就绪")
        await self._cancel_active(socket)
        self._suppress_output.clear()
        self._drop_until_next_response = False
        await socket.send(json.dumps(openai_user_message(content, frame), ensure_ascii=False))
        if trigger:
            await socket.send(json.dumps(openai_response_create()))

    def send_turn(self, content: str, frame: str | None) -> None:
        loop = self._loop
        if self._closing or self._socket is None or loop is None or loop.is_closed():
            raise RuntimeError("OpenAI Realtime 会话未就绪")
        asyncio.run_coroutine_threadsafe(self._send_user_content(content, frame, trigger=True), loop).result(timeout=5.0)

    async def _send_task_notice(self, content: str) -> None:
        await self._send_user_content(content, None, trigger=True)

    def send_task_notice(self, _event_id: str, content: str) -> None:
        loop = self._loop
        if self._closing or self._socket is None or loop is None or loop.is_closed():
            raise RuntimeError("OpenAI Realtime 会话未就绪")
        asyncio.run_coroutine_threadsafe(self._send_task_notice(content), loop).result(timeout=5.0)

    async def _send_audio(self, pcm16: bytes, frame: bytes) -> None:
        socket = self._socket
        if socket is None or self._closing:
            raise RuntimeError("OpenAI Realtime 会话未就绪")
        if frame:
            self._latest_frame = frame
        if not pcm16:
            return
        await socket.send(json.dumps(openai_audio_append(pcm16), ensure_ascii=False))

    def send_audio_video(self, pcm: bytes, jpeg: bytes) -> None:
        if len(jpeg) > _MAX_FRAME_BYTES:
            raise ValueError("实时音视频块过大")
        pcm16 = resample_16k_float32le_to_24k_pcm16(pcm)
        if not pcm16 and not jpeg:
            raise ValueError("OpenAI Realtime 需要音频或画面")
        loop = self._loop
        if self._socket is None or loop is None or loop.is_closed():
            raise RuntimeError("OpenAI Realtime 会话未就绪")
        asyncio.run_coroutine_threadsafe(self._send_audio(pcm16, jpeg), loop).result(timeout=5.0)

    async def _send_frame(self, jpeg: bytes) -> None:
        socket = self._socket
        if socket is None or self._closing:
            raise RuntimeError("OpenAI Realtime 会话未就绪")
        self._latest_frame = jpeg

    def send_frame(self, jpeg: bytes) -> None:
        """Cache a fresh screenshot for the next speech-start/turn item."""
        if not jpeg:
            raise ValueError("OpenAI Realtime 需要 JPEG 画面")
        if len(jpeg) > _MAX_FRAME_BYTES:
            raise ValueError("实时音视频块过大")
        loop = self._loop
        if self._socket is None or loop is None or loop.is_closed():
            raise RuntimeError("OpenAI Realtime 会话未就绪")
        asyncio.run_coroutine_threadsafe(self._send_frame(jpeg), loop).result(timeout=5.0)

    async def _send_tool_result(self, tool_call_id: str, content: str) -> None:
        socket = self._socket
        if socket is None or self._closing:
            raise RuntimeError("OpenAI Realtime 会话未就绪")
        await self._send_tool_output(socket, tool_call_id, content, auto_response=not self.config.dual_brain)

    def send_tool_result(self, tool_call_id: str, content: str) -> None:
        with self._tool_lock:
            name = self._tool_names.pop(tool_call_id, None)
        if name is None:
            raise RuntimeError("OpenAI 工具调用不存在或已完成")
        loop = self._loop
        if self._socket is None or loop is None or loop.is_closed():
            raise RuntimeError("OpenAI Realtime 会话未就绪")
        asyncio.run_coroutine_threadsafe(self._send_tool_result(tool_call_id, content), loop).result(timeout=5.0)

    async def _interrupt_remote(self) -> None:
        socket = self._socket
        if socket is None:
            return
        active = self._active_response_id
        if active is not None and active not in self._cancelled:
            self._cancelled.add(active)
            with contextlib.suppress(Exception):
                await socket.send(json.dumps({"type": "response.cancel"}))
        self._drop_until_next_response = True
        with contextlib.suppress(Exception):
            await socket.send(json.dumps({"type": "input_audio_buffer.clear"}))

    def interrupt(self) -> None:
        loop = self._loop
        if self._socket is None or loop is None or loop.is_closed() or self._suppress_output.is_set():
            return
        self._suppress_output.set()
        self.emit({"type": "interrupted"})
        asyncio.run_coroutine_threadsafe(self._interrupt_remote(), loop).result(timeout=5.0)

    async def _close_remote(self, reason: str) -> None:
        socket = self._socket
        if socket is not None:
            with contextlib.suppress(Exception):
                await socket.close(code=1000, reason=reason[:123])

    def stop(self, *, reason: str = "user_stopped") -> None:
        if self._closing:
            return
        self._closing = True
        socket, loop = self._socket, self._loop
        if socket is not None and loop is not None and not loop.is_closed():
            try:
                asyncio.run_coroutine_threadsafe(self._close_remote(reason), loop).result(timeout=5.0)
            except Exception:
                logger.debug("关闭 OpenAI Realtime 会话失败", exc_info=True)
        thread = self._thread
        if thread is not None and thread is not threading.current_thread():
            thread.join(timeout=3.0)
