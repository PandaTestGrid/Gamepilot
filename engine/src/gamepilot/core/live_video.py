"""Realtime audio+video sessions for ModelBest, OpenAI Realtime and Google Gemini Live.

ModelBest uses its FC Omni WebSocket envelope. Google Live and OpenAI Realtime are handled
by independent adapters while the RPC, frontend captions and device tools stay shared.
"""

from __future__ import annotations

import asyncio
import base64
import contextlib
import dataclasses
import json
import logging
import re
import threading
import time
import uuid
from collections import deque
from collections.abc import Callable
from typing import TYPE_CHECKING, Any
from urllib.parse import parse_qsl, quote, urlencode, urlsplit, urlunsplit

from websockets.asyncio.client import connect as websocket_connect
from websockets.exceptions import InvalidStatus

from .live_brain_notice import format_dual_brain_notice
from .live_device_tools import DRAW_ON_SCREEN_TOOL, LIVE_DEVICE_TOOLS
from .live_instruction import format_live_instruction, realtime_tools, realtime_turn_content, validate_turn_frame
from .live_key_tools import HELD_KEY_TOOLS
from .live_tap import TAP_FORMAT, TAP_TOOL, provider_tap_error, tap_arguments
from .live_task_notice import format_task_notice

if TYPE_CHECKING:
    from .google_live import GoogleLiveSession
    from .openai_realtime import OpenAIRealtimeSession

logger = logging.getLogger("gamepilot.live_video")

EventSink = Callable[[dict[str, Any]], None]

# ModelBest 握手前用 HTTP 状态码报错（见 platform.modelbest.cn/console/docs/errors），这里翻译成可直接处理的中文。
_REALTIME_STATUS_HINTS: dict[int, str] = {
    400: "请求参数或会话配置不符合要求",
    401: "API Key 缺失、无效或已失效",
    402: "账户额度或余额不足，或未满足计费条件（若控制台仍有积分，请确认积分是否适用于当前模型）",
    403: "账号被禁用或无权访问该模型",
    404: "模型名或地址不存在，请核对模型与 Base URL",
    409: "请求冲突",
    413: "请求体过大",
    429: "请求过于频繁触发限流（MiniCPM-o 默认 30 RPM），请稍后再试",
}
_INIT_ERROR_HINTS: dict[str, str] = {
    "queue_full": "排队已满，请稍后再试",
    "worker_busy": "服务繁忙，请稍后再试",
    "session_failed": "会话初始化失败，请稍后再试",
}


def friendly_modelbest_error(error: BaseException, *, model: str = "") -> str | None:
    """Translate a ModelBest websocket handshake rejection into an actionable Chinese message."""
    if not isinstance(error, InvalidStatus):
        return None
    response = getattr(error, "response", None)
    try:
        status = int(getattr(response, "status_code", 0) or 0)
    except (TypeError, ValueError):
        status = 0
    hint = _REALTIME_STATUS_HINTS.get(status)
    if hint is None:
        hint = "平台或上游服务临时异常，请稍后再试" if status >= 500 else "握手被服务端拒绝"
    request_id = ""
    headers = getattr(response, "headers", None)
    if headers is not None:
        with contextlib.suppress(Exception):
            request_id = str(headers.get("X-Request-Id") or "")
    name = f"ModelBest（{model}）" if model else "ModelBest"
    suffix = f"，请求号 {request_id}" if request_id else ""
    return f"{name} 连接被拒：HTTP {status}，{hint}{suffix}"
_WS_TOKEN = re.compile(r"^[!#$%&'*+\-.^_`|~0-9A-Za-z]+$")
_DEVICE_TOOLS: list[dict[str, Any]] = [
    TAP_TOOL,
    {
        "type": "function",
        "function": {
            "name": "swipe_screen",
            "description": "在当前画面上从 (fromX,fromY) 拖到 (toX,toY)，使用归一化坐标。",
            "parameters": {
                "type": "object",
                "properties": {
                    "fromX": {"type": "number"},
                    "fromY": {"type": "number"},
                    "toX": {"type": "number"},
                    "toY": {"type": "number"},
                    "durationMs": {"type": "number"},
                },
                "required": ["fromX", "fromY", "toX", "toY"],
                "additionalProperties": False,
            },
        },
    },
    {
        "type": "function",
        "function": {
            "name": "type_text",
            "description": "向当前已聚焦的输入框输入文字，不自动发送。",
            "parameters": {
                "type": "object",
                "properties": {"text": {"type": "string"}},
                "required": ["text"],
                "additionalProperties": False,
            },
        },
    },
    {
        "type": "function",
        "function": {
            "name": "press_key",
            "description": "短按一次并立即松开，如空格跳跃。持续移动用 key_down，不要重复短按。",
            "parameters": {
                "type": "object",
                "properties": {"key": {"type": "string"}},
                "required": ["key"],
                "additionalProperties": False,
            },
        },
    },
    {
        "type": "function",
        "function": {
            "name": "keyboard_control",
            "description": "仅用于有明确时长的短序列，必须成对 down/up。Windows 仅 native。持续移动用 key_down。",
            "parameters": {
                "type": "object",
                "properties": {
                    "mode": {"type": "string", "enum": ["mapped", "native"]},
                    "events": {
                        "type": "array",
                        "minItems": 1,
                        "maxItems": 100,
                        "items": {
                            "type": "object",
                            "properties": {
                                "atMs": {"type": "integer", "minimum": 0, "maximum": 10000},
                                "phase": {"type": "string", "enum": ["down", "up"]},
                                "key": {"type": "string"},
                                "keycode": {"type": "integer", "minimum": 0},
                            },
                            "required": ["atMs", "phase"],
                            "additionalProperties": False,
                        },
                    },
                },
                "required": ["mode", "events"],
                "additionalProperties": False,
            },
        },
    },
]
_DELEGATE_TOOL: dict[str, Any] = {
    "type": "function",
    "function": {
        "name": "delegate_task",
        "description": (
            "把复杂任务交给 GamePilot Agent 推理和执行：需要多步规划、搜索、排错、理解复杂界面、"
            "修改/运行工作流，或无法用一次快速鼠标键盘动作完成时调用。已有 Agent 任务时，"
            "用户新给的操作（包括单步动作）也通过此工具选择提交方式，不直接抢占设备。"
        ),
        "parameters": {
            "type": "object",
            "properties": {
                "message": {
                    "type": "string",
                    "description": "queue/replace 传完整新任务及期望结果；steer 只传对当前任务的补充或修正。",
                },
                "mode": {
                    "type": "string",
                    "enum": ["queue", "steer", "replace"],
                    "description": "queue 空闲时启动、忙时排到后面；steer 引导当前任务；replace 明确取消当前任务并执行新目标。",
                },
                "task_id": {
                    "type": "string",
                    "description": "steer 或替换运行中的任务时必传：先前委派或 task_control(status) 返回的 taskId。排队不传。",
                },
            },
            "required": ["message", "mode"],
            "additionalProperties": False,
        },
    },
}
_TASK_CONTROL_TOOL = {
    "type": "function",
    "function": {
        "name": "task_control",
        "description": "查询进度 status，不打断任务；暂停 pause；从最新画面恢复 resume；停止 stop。",
        "parameters": {
            "type": "object",
            "properties": {"op": {"type": "string", "enum": ["status", "pause", "resume", "stop"]}},
            "required": ["op"],
            "additionalProperties": False,
        },
    },
}
_REALTIME_TOOLS = [*_DEVICE_TOOLS, *LIVE_DEVICE_TOOLS, *HELD_KEY_TOOLS, DRAW_ON_SCREEN_TOOL, _DELEGATE_TOOL, _TASK_CONTROL_TOOL]


@dataclasses.dataclass(frozen=True)
class LiveVideoConfig:
    api_key: str
    base_url: str
    model: str
    system_prompt: str
    dual_brain: bool = False


def _session_tools(config: LiveVideoConfig) -> list[dict[str, Any]]:
    """The direct bridge uses explicit turn markers instead of task delegation."""
    if not config.dual_brain:
        return _REALTIME_TOOLS
    return realtime_tools([*_DEVICE_TOOLS, *LIVE_DEVICE_TOOLS, *HELD_KEY_TOOLS, DRAW_ON_SCREEN_TOOL])


@dataclasses.dataclass(frozen=True)
class _QueuedUnit:
    input_id: str
    audio_base64: str
    frame_base64: str


def build_realtime_url(base_url: str, model: str) -> str:
    """Build the Omni endpoint from either an HTTP base URL or the full WS URL."""
    parsed = urlsplit(base_url.strip())
    scheme = {"http": "ws", "https": "wss", "ws": "ws", "wss": "wss"}.get(parsed.scheme.lower())
    if scheme is None or not parsed.netloc:
        raise ValueError("Base URL 必须是有效的 HTTP(S) 或 WS(S) 地址")
    path = parsed.path.rstrip("/")
    if not path.endswith("/v1/realtime"):
        path = f"{path}/realtime" if path.endswith("/v1") else f"{path}/v1/realtime"
    query = dict(parse_qsl(parsed.query, keep_blank_values=True))
    query.update({"mode": "omni", "model": model.strip()})
    return urlunsplit((scheme, parsed.netloc, path, urlencode(query, quote_via=quote), ""))


def _audio_base64(value: object) -> str | None:
    if not isinstance(value, str) or not value:
        return None
    return value.rsplit(",", 1)[-1] if value.startswith("data:") else value


def _delta_payloads(event: dict[str, Any], *, audio_key: str = "audio") -> list[dict[str, Any]]:
    payloads: list[dict[str, Any]] = []
    text = event.get("text")
    if isinstance(text, str) and text:
        payloads.append({"type": "text", "text": text, "endOfTurn": bool(event.get("end_of_turn"))})
    audio = _audio_base64(event.get(audio_key))
    if audio:
        rate = event.get("sample_rate")
        payloads.append(
            {
                "type": "audio",
                "audioBase64": audio,
                "sampleRate": rate if type(rate) is int and rate >= 8_000 else 24_000,
                "encoding": "float32le",
            }
        )
    return payloads


def normalize_event(event: dict[str, Any]) -> list[dict[str, Any]]:
    """Convert one FC/legacy server event into zero or more bridge payloads."""
    event_type = event.get("type")
    if event_type == "session.created":
        session_id = event.get("session_id")
        return [{"type": "ready", "remoteSessionId": session_id if isinstance(session_id, str) else ""}]
    if event_type == "session.queued":
        estimate = event.get("estimated_wait_s", event.get("estimatedWaitSeconds"))
        return [
            {
                "type": "queued",
                "position": event.get("position"),
                "estimatedWaitSeconds": estimate if isinstance(estimate, (int, float)) else None,
            }
        ]
    if event_type == "response.spoken.delta":
        payloads: list[dict[str, Any]] = []
        steps = event.get("steps")
        if isinstance(steps, list):
            text = "".join(
                step["text"]
                for step in steps
                if isinstance(step, dict)
                and step.get("kind") == "text"
                and isinstance(step.get("text"), str)
            )
            if text:
                payloads.append({"type": "text", "text": text, "endOfTurn": False})
        payloads.extend(_delta_payloads(event))
        return payloads
    if event_type == "response.spoken.end":
        reason = event.get("reason")
        return [{"type": "turn_completed"}] if reason in {"listen", "turn_eos"} else []
    if event_type == "response.tool_call.done":
        call = event.get("call")
        tool_call_id = event.get("tool_call_id")
        error = event.get("error")
        if not isinstance(tool_call_id, str) or not tool_call_id.strip():
            return [{"type": "tool_error", "message": "缺少工具调用编号，未发送操作"}]
        if error is not None or not isinstance(call, dict):
            if (isinstance(call, dict) and call.get("name") == "tap_screen") or any(
                marker in str(error) for marker in ("tap_screen", "param 'point'")
            ):
                return [{"type": "tool_error", "toolName": "tap_screen", "message": provider_tap_error(error)}]
            return [{"type": "tool_error", "message": "模型工具参数无效，未发送操作"}]
        name = call.get("name")
        arguments = call.get("arguments")
        if not isinstance(name, str) or not name:
            return [{"type": "tool_error", "message": "缺少工具名，未发送操作"}]
        if name == "tap_screen":
            try:
                arguments = tap_arguments(arguments)
            except ValueError as exc:
                return [{"type": "tool_error", "toolName": name, "message": f"{exc}，未发送点击"}]
        return [
            {
                "type": "tool_call",
                "toolCallId": tool_call_id,
                "toolName": name,
                "arguments": arguments if isinstance(arguments, str) else json.dumps(arguments or {}, ensure_ascii=False),
            }
        ]
    if event_type in {"response.output.delta", "response.output.delta/audio", "response.output.delta/text"}:
        kind = event.get("kind") or event_type.rsplit("/", 1)[-1]
        if kind == "audio":
            return _delta_payloads(event, audio_key="delta")
        if kind == "text":
            return _delta_payloads({key: value for key, value in event.items() if key != "audio"}, audio_key="unused")
        return []
    if event_type == "response.output_audio.delta":
        return _delta_payloads(event, audio_key="delta")
    if event_type == "response.done":
        return [{"type": "turn_completed"}]
    if event_type == "input_audio_transcription.completed" or event_type == "user.transcript":
        text = event.get("text") or event.get("transcript")
        return [{"type": "user_transcript", "text": text if isinstance(text, str) else ""}]
    if event_type == "error":
        error = event.get("error")
        if isinstance(error, dict):
            code = error.get("code")
            message = error.get("message")
        else:
            code = event.get("code")
            message = event.get("message") or (error if isinstance(error, str) else None)
        return [
            {
                "type": "error",
                "code": code if isinstance(code, str) and code else "realtime_error",
                "message": message if isinstance(message, str) and message else "实时音视频服务出错",
            }
        ]
    if event_type == "session.closed":
        return [{"type": "closed", "reason": event.get("reason")}]
    return []


def _session_init(config: LiveVideoConfig) -> str:
    return json.dumps(
        {
            "type": "session.init",
            "payload": {
                "protocol_version": "5",
                "input_mode": "omni",
                "mode": "full_duplex",
                "fc_duplex": True,
                "generate_audio": True,
                "system": {
                    "segments": [{"kind": "text", "text": config.system_prompt}],
                    "tools": _session_tools(config),
                },
                "config": {"decoding_policy": "constrained_decoding"},
            },
        },
        ensure_ascii=False,
    )


class LiveVideoSession:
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
        self._input_sequence = 0
        self._unit_lock = threading.Lock()
        self._pending_input_id: str | None = None
        self._queued_units: deque[_QueuedUnit] = deque()
        self._force_listen_pending = False
        self._turn_frame: str | None = None

    def emit(self, payload: dict[str, Any]) -> None:
        outgoing = {"sessionId": self.id, **payload}
        try:
            self._emit_raw(outgoing)
        except Exception:
            logger.exception("实时音视频事件推送失败")
        finally:
            if self._on_terminal is not None and payload.get("type") in {"closed", "error"}:
                self._on_terminal(self.id)

    def _validated_token(self) -> str:
        api_key = self.config.api_key.strip()
        if not api_key or not _WS_TOKEN.fullmatch(api_key):
            raise ValueError("ModelBest API Key 包含 WebSocket 子协议不支持的字符")
        return api_key

    def _safe_error(self, error: BaseException) -> str:
        message = friendly_modelbest_error(error, model=self.config.model) or str(error) or type(error).__name__
        key = self.config.api_key.strip()
        return message.replace(key, "<redacted>") if key else message

    def start(self, *, timeout: float = 35.0) -> None:
        if self._thread is not None:
            raise RuntimeError("实时音视频会话已经启动")
        self._thread = threading.Thread(target=self._thread_main, name=f"live-video-{self.id[:8]}", daemon=True)
        self._thread.start()
        if not self._ready.wait(timeout):
            self.stop(reason="connect_timeout")
            raise RuntimeError("连接实时音视频服务超时")
        if self._start_error is not None:
            raise RuntimeError(f"实时音视频连接失败：{self._safe_error(self._start_error)}") from self._start_error

    def _thread_main(self) -> None:
        try:
            asyncio.run(self._main())
        except BaseException as exc:
            message = self._safe_error(exc)
            logger.error("实时音视频线程异常: %s", message)
            if not self._ready.is_set():
                self._start_error = exc
                self._ready.set()
            elif not self._closing:
                self.emit({"type": "error", "code": "worker_failed", "message": message})

    async def _main(self) -> None:
        remote_closed = False
        handled_calls: deque[str] = deque(maxlen=200)
        retry_until = 0.0
        try:
            token = self._validated_token()
            url = build_realtime_url(self.config.base_url, self.config.model)
            logger.info("实时音视频连接 model=%s url=%s", self.config.model, url)
            async with websocket_connect(
                url,
                subprotocols=["map.realtime", f"map-api-key.{token}"],
                open_timeout=30.0,
                close_timeout=5.0,
                ping_interval=20.0,
                ping_timeout=20.0,
                max_size=128 * 1024 * 1024,
            ) as socket:
                self._socket = socket
                self._loop = asyncio.get_running_loop()
                await socket.send(_session_init(self.config))
                async for raw in socket:
                    try:
                        event = json.loads(raw)
                    except (TypeError, UnicodeDecodeError, json.JSONDecodeError):
                        logger.debug("忽略无法解析的实时音视频事件")
                        continue
                    if not isinstance(event, dict):
                        continue
                    event_type = event.get("type")
                    if event_type == "session.created":
                        if not self._ready.is_set():
                            self._ready.set()
                        session_id = event.get("session_id")
                        self.emit(
                            {
                                "type": "ready",
                                "remoteSessionId": session_id if isinstance(session_id, str) else "",
                            }
                        )
                        logger.info("实时音视频会话已创建 remote=%s", session_id if isinstance(session_id, str) else "-")
                        continue
                    if not self._ready.is_set():
                        if event_type == "error":
                            payload = normalize_event(event)[0]
                            code = str(payload.get("code") or "")
                            hint = _INIT_ERROR_HINTS.get(code)
                            detail = str(payload.get("message") or "")
                            raise RuntimeError(f"ModelBest 会话初始化失败：{hint}（{code}）" if hint else detail)
                        if event_type == "session.closed":
                            raise RuntimeError(str(event.get("reason") or "会话在创建前关闭"))
                        continue
                    if event_type == "response.unit.committed":
                        next_unit = self._acknowledge(event)
                        logger.info("实时音视频 unit ACK committed=%s next=%s", event.get("unit_index"), next_unit.input_id if next_unit else "-")
                        if next_unit is not None:
                            await self._send_unit(next_unit)
                        continue
                    if event_type not in {"error", "session.closed"} and self._suppress_output.is_set():
                        if event_type == "response.spoken.end" and event.get("reason") in {"listen", "turn_eos"}:
                            self._suppress_output.clear()
                            self.emit({"type": "turn_completed"})
                        continue
                    payloads = normalize_event(event)
                    if event_type == "response.tool_call.done":
                        call_id = event.get("tool_call_id")
                        if isinstance(call_id, str) and call_id.strip():
                            if call_id in handled_calls:
                                continue
                            handled_calls.append(call_id)
                            # Valid calls are answered by the desktop after execution. Failed
                            # parses have no executor, but FC still expects the matching result.
                            payload = payloads[0]
                            if payload["type"] == "tool_error":
                                message = payload["message"]
                                if payload.get("toolName") == "tap_screen":
                                    now = asyncio.get_running_loop().time()
                                    message += "。" + TAP_FORMAT
                                    if now >= retry_until:
                                        retry_until = now + 12
                                        message += "仅当原指令仍有效且目标明确时，按最新画面重新定位并纠正一次。"
                                    else:
                                        message += "停止重试，请用户确认目标。"
                                await self._send_tool_result(
                                    call_id,
                                    json.dumps({"status": "error", "sent": False, "message": message}, ensure_ascii=False),
                                )
                            elif payload.get("toolName") == "tap_screen":
                                retry_until = 0.0
                    if event_type != "response.spoken.delta":
                        detail = event.get("reason") or event.get("code") or ""
                        if not detail and event_type == "error" and payloads:
                            detail = payloads[0].get("message") or ""
                        call = event.get("call")
                        if isinstance(call, dict):
                            detail = f"{detail} tool={call.get('name', '')}".strip()
                        logger.info("实时音视频事件 type=%s detail=%s", event_type, detail)
                        if event_type in {"response.warning", "response.tool_call.done"}:
                            if event_type == "response.tool_call.done":
                                call = event.get("call")
                                safe = {
                                    "type": event_type,
                                    "tool_call_id": event.get("tool_call_id"),
                                    "tool": call.get("name") if isinstance(call, dict) else None,
                                    "error": event.get("error"),
                                }
                            else:
                                safe = {
                                    key: value
                                    for key, value in event.items()
                                    if key not in {"audio", "steps", "delta", "video_frames"}
                                }
                            logger.info("实时音视频诊断事件=%s", json.dumps(safe, ensure_ascii=False)[:2_000])
                    for payload in payloads:
                        self.emit(payload)
                        if payload.get("type") in {"error", "closed"}:
                            remote_closed = True
                    if remote_closed:
                        break
        except BaseException as exc:
            if not self._ready.is_set():
                self._start_error = exc
                self._ready.set()
            elif not self._closing and not remote_closed:
                self.emit({"type": "error", "code": "stream_failed", "message": self._safe_error(exc)})
        finally:
            self._socket = None
            with self._unit_lock:
                self._pending_input_id = None
                self._queued_units.clear()
            if not self._ready.is_set():
                self._start_error = RuntimeError("会话在创建前关闭")
                self._ready.set()
            if not self._closing and not remote_closed:
                self.emit({"type": "closed"})

    def _acknowledge(self, event: dict[str, Any]) -> _QueuedUnit | None:
        acknowledged = event.get("input_id")
        with self._unit_lock:
            pending = self._pending_input_id
            if pending is None:
                return None
            if isinstance(acknowledged, str) and acknowledged and acknowledged != pending:
                logger.warning("忽略不匹配的 unit ACK: pending=%s ack=%s", pending, acknowledged)
                return None
            self._pending_input_id = None
            if not self._queued_units:
                return None
            next_unit = self._queued_units.popleft()
            self._pending_input_id = next_unit.input_id
            return next_unit

    async def _send_unit(self, unit: _QueuedUnit) -> None:
        socket = self._socket
        if socket is None:
            raise RuntimeError("实时音视频会话未就绪")
        with self._unit_lock:
            force_listen = self._force_listen_pending
            self._force_listen_pending = False
            frame = self._turn_frame or unit.frame_base64
            self._turn_frame = None
        input_payload: dict[str, Any] = {
            "input_id": unit.input_id,
            "audio_base64": unit.audio_base64,
            "sample_rate": 16_000,
            "video_frames": [frame],
        }
        if force_listen:
            input_payload["force_listen"] = True
        logger.info("实时音视频发送 unit=%s force_listen=%s", unit.input_id, force_listen)
        await socket.send(
            json.dumps(
                {
                    "type": "input.append",
                    "input": input_payload,
                }
            )
        )

    async def _send_tool_result(self, tool_call_id: str, content: str) -> None:
        socket = self._socket
        if socket is None:
            raise RuntimeError("实时音视频会话未就绪")
        if len(content.encode("utf-8")) <= 2_000:
            await socket.send(
                json.dumps(
                    {"type": "input.tool_result", "tool_call_id": tool_call_id, "content": content},
                    ensure_ascii=False,
                )
            )
            return
        for offset in range(0, len(content), 1_000):
            await socket.send(
                json.dumps(
                    {
                        "type": "input.tool_result.delta",
                        "tool_call_id": tool_call_id,
                        "delta": content[offset : offset + 1_000],
                    },
                    ensure_ascii=False,
                )
            )
        await socket.send(json.dumps({"type": "input.tool_result.done", "tool_call_id": tool_call_id}))

    def send_tool_result(self, tool_call_id: str, content: str) -> None:
        loop = self._loop
        if self._socket is None or loop is None or loop.is_closed():
            raise RuntimeError("实时音视频会话未就绪")
        future = asyncio.run_coroutine_threadsafe(self._send_tool_result(tool_call_id, content), loop)
        future.result(timeout=5.0)

    async def _send_task_notice(self, event_id: str, content: str) -> None:
        socket = self._socket
        if socket is None or self._closing:
            raise RuntimeError("实时音视频会话未就绪")
        # FC v5 consumes a standalone event on the next audio/video unit.
        await socket.send(json.dumps(
            {"type": "input.standalone_event", "content": content, "event_id": event_id}, ensure_ascii=False,
        ))

    def send_task_notice(self, event_id: str, content: str) -> None:
        loop = self._loop
        if self._closing or self._socket is None or loop is None or loop.is_closed():
            raise RuntimeError("实时音视频会话未就绪")
        asyncio.run_coroutine_threadsafe(self._send_task_notice(event_id, content), loop).result(timeout=5.0)

    async def _send_turn(self, content: str, frame: str | None) -> None:
        # FC v5 consumes text on the next ACK-gated unit. Preserve queued audio,
        # but never pair the new text with frames captured before this turn.
        with self._unit_lock:
            self._turn_frame = frame
            if frame:
                self._queued_units = deque(dataclasses.replace(unit, frame_base64=frame) for unit in self._queued_units)
            self._force_listen_pending = False
        self._suppress_output.clear()
        await self._send_task_notice(f"turn-{uuid.uuid4().hex}", content)

    def send_turn(self, content: str, frame: str | None) -> None:
        loop = self._loop
        if self._closing or self._socket is None or loop is None or loop.is_closed():
            raise RuntimeError("实时音视频会话未就绪")
        asyncio.run_coroutine_threadsafe(self._send_turn(content, frame), loop).result(timeout=5.0)

    def send_audio_video(self, pcm: bytes, jpeg: bytes) -> None:
        if not pcm:
            raise ValueError("音视频双工每帧必须包含音频")
        if not jpeg:
            raise ValueError("音视频双工每帧必须包含 JPEG 画面")
        if len(pcm) > 1_048_576 or len(jpeg) > 8 * 1_048_576:
            raise ValueError("实时音视频块过大")
        loop = self._loop
        if self._socket is None or loop is None or loop.is_closed():
            raise RuntimeError("实时音视频会话未就绪")
        audio_encoded = base64.b64encode(pcm).decode("ascii")
        frame_encoded = base64.b64encode(jpeg).decode("ascii")
        with self._unit_lock:
            self._input_sequence += 1
            unit = _QueuedUnit(
                input_id=f"unit_{self._input_sequence:03d}",
                audio_base64=audio_encoded,
                frame_base64=frame_encoded,
            )
            immediate: _QueuedUnit | None = None
            if self._pending_input_id is None:
                self._pending_input_id = unit.input_id
                immediate = unit
            else:
                if len(self._queued_units) >= 2:
                    dropped = self._queued_units.popleft()
                    logger.info("实时音视频 ACK 排队已满，丢弃旧 unit=%s", dropped.input_id)
                self._queued_units.append(unit)
        if immediate is None:
            return
        future = asyncio.run_coroutine_threadsafe(self._send_unit(immediate), loop)
        try:
            future.result(timeout=5.0)
        except BaseException:
            with self._unit_lock:
                if self._pending_input_id == immediate.input_id:
                    self._pending_input_id = None
            raise

    def interrupt(self) -> None:
        if self._socket is None or not self._ready.is_set() or self._suppress_output.is_set():
            return
        with self._unit_lock:
            self._force_listen_pending = True
            self._turn_frame = None
        self._suppress_output.set()
        logger.info("用户打断实时音视频输出，等待下一 unit 携带 force_listen")
        self.emit({"type": "interrupted"})

    async def _close_remote(self, reason: str) -> None:
        socket = self._socket
        if socket is None:
            return
        with contextlib.suppress(Exception):
            await socket.send(json.dumps({"type": "session.close", "reason": reason}, ensure_ascii=False))
        with contextlib.suppress(Exception):
            await socket.close(code=1000, reason=reason[:123])

    def stop(self, *, reason: str = "user_stopped") -> None:
        if self._closing:
            return
        self._closing = True
        with self._unit_lock:
            self._pending_input_id = None
            self._queued_units.clear()
            self._force_listen_pending = False
        socket, loop = self._socket, self._loop
        if socket is not None and loop is not None and not loop.is_closed():
            try:
                future = asyncio.run_coroutine_threadsafe(self._close_remote(reason), loop)
                future.result(timeout=5.0)
            except Exception:
                logger.debug("关闭实时音视频会话失败", exc_info=True)
        thread = self._thread
        if thread is not None and thread is not threading.current_thread():
            thread.join(timeout=3.0)
        self.emit({"type": "closed", "reason": reason})


class LiveVideoHub:
    def __init__(self, emit: EventSink, *, max_sessions: int = 2) -> None:
        self._emit = emit
        self._max_sessions = max_sessions
        self._lock = threading.RLock()
        self._sessions: dict[str, LiveVideoSession | GoogleLiveSession | OpenAIRealtimeSession] = {}
        self._last_used: dict[str, float] = {}

    def _discard(self, session_id: str) -> None:
        with self._lock:
            self._sessions.pop(session_id, None)
            self._last_used.pop(session_id, None)

    def _touch(self, session_id: str) -> None:
        with self._lock:
            if session_id in self._sessions:
                self._last_used[session_id] = time.monotonic()

    @staticmethod
    def _stop_evicted(session: LiveVideoSession | GoogleLiveSession | OpenAIRealtimeSession) -> None:
        with contextlib.suppress(Exception):
            session.stop(reason="replaced")

    def start(self, config: LiveVideoConfig) -> str:
        from .google_live import GoogleLiveSession, is_google_live
        from .openai_realtime import OpenAIRealtimeSession, is_openai_realtime

        evicted: list[LiveVideoSession | GoogleLiveSession | OpenAIRealtimeSession] = []
        with self._lock:
            # 不因为残留的旧会话拒绝新连接：回收最久没有活动的会话（例如窗口刷新后丢失了 sessionId 的孤儿会话）。
            while len(self._sessions) >= self._max_sessions and self._sessions:
                victim_id = min(self._sessions, key=lambda sid: self._last_used.get(sid, 0.0))
                victim = self._sessions.pop(victim_id)
                self._last_used.pop(victim_id, None)
                evicted.append(victim)
            if is_google_live(config.base_url):
                session_type = GoogleLiveSession
            elif is_openai_realtime(config.base_url, config.model):
                session_type = OpenAIRealtimeSession
            else:
                session_type = LiveVideoSession
            logger.info("实时双工会话启动: model=%s dual_brain=%s", config.model, config.dual_brain)
            session = session_type(config, self._emit, on_terminal=self._discard)
            self._sessions[session.id] = session
            self._last_used[session.id] = time.monotonic()
        for victim in evicted:
            logger.warning("实时音视频会话已满，回收最久未活动的会话 %s 以接受新连接", victim.id[:8])
            threading.Thread(
                target=self._stop_evicted,
                args=(victim,),
                name=f"live-evict-{victim.id[:8]}",
                daemon=True,
            ).start()
        try:
            session.start()
        except BaseException:
            with self._lock:
                self._sessions.pop(session.id, None)
                self._last_used.pop(session.id, None)
            raise
        return session.id

    def _get(self, session_id: str) -> LiveVideoSession | GoogleLiveSession | OpenAIRealtimeSession:
        with self._lock:
            session = self._sessions.get(session_id)
        if session is None:
            raise KeyError("实时音视频会话不存在或已结束")
        return session

    def send_audio_video_base64(self, session_id: str, audio_encoded: str, frame_encoded: str) -> None:
        try:
            pcm = base64.b64decode(audio_encoded, validate=True)
            frame = base64.b64decode(frame_encoded, validate=True)
        except ValueError as exc:
            raise ValueError("实时音视频不是有效的 Base64") from exc
        self._get(session_id).send_audio_video(pcm, frame)
        self._touch(session_id)

    def interrupt(self, session_id: str) -> None:
        self._get(session_id).interrupt()
        self._touch(session_id)

    def send_tool_result(self, session_id: str, tool_call_id: str, content: str) -> None:
        self._get(session_id).send_tool_result(tool_call_id, content)
        self._touch(session_id)

    def send_task_outcome(self, session_id: str, task_id: str, status: str, result: str) -> None:
        session = self._get(session_id)
        session.send_task_notice(f"notice-{task_id}", format_task_notice(task_id, status, result))
        self._touch(session_id)

    def push_frame(self, session_id: str, frame_base64: str) -> bool:
        """Push a fresh screenshot independently of the one-second audio unit when supported."""
        try:
            frame = base64.b64decode(frame_base64, validate=True)
        except ValueError as exc:
            raise ValueError("画面不是有效的 Base64") from exc
        if not frame:
            raise ValueError("画面不能为空")
        session = self._get(session_id)
        sender = getattr(session, "send_frame", None)
        if not callable(sender):
            return False
        sender(frame)
        self._touch(session_id)
        return True

    def send_instruction(self, session_id: str, text: str, frame_base64: str | None = None) -> None:
        session = self._get(session_id)
        if session.config.dual_brain:
            frame = validate_turn_frame(frame_base64) if frame_base64 else None
            session.send_turn(realtime_turn_content(text, continuation=False), frame)
        else:
            session.send_task_notice(f"user-{uuid.uuid4().hex}", format_live_instruction(text))
        self._touch(session_id)

    def continue_turn(self, session_id: str, frame_base64: str, prompt: str) -> None:
        session = self._get(session_id)
        if not session.config.dual_brain:
            raise ValueError("普通双工会话不支持画面续环")
        session.send_turn(realtime_turn_content(prompt, continuation=True), validate_turn_frame(frame_base64))
        self._touch(session_id)

    def send_brain_notice(self, session_id: str, notice_id: str, content: str) -> None:
        session = self._get(session_id)
        session.send_task_notice(f"brain-{notice_id}", format_dual_brain_notice(content))
        self._touch(session_id)

    def stop(self, session_id: str, *, reason: str = "user_stopped") -> None:
        with self._lock:
            session = self._sessions.pop(session_id, None)
            self._last_used.pop(session_id, None)
        if session is not None:
            session.stop(reason=reason)

    def stop_all(self) -> int:
        with self._lock:
            sessions = list(self._sessions.values())
            self._sessions.clear()
            self._last_used.clear()
        for session in sessions:
            session.stop(reason="safety_stop")
        return len(sessions)
