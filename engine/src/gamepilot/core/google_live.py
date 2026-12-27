"""Google Gemini Live BidiGenerateContent transport (including ephemeral constrained tokens)."""

from __future__ import annotations

import asyncio
import base64
import contextlib
import json
import logging
import re
import sys
import threading
import uuid
from array import array
from collections import deque
from collections.abc import Callable
from typing import TYPE_CHECKING, Any
from urllib.parse import parse_qsl, quote, urlencode, urlsplit, urlunsplit

from websockets.asyncio.client import connect as websocket_connect

from .live_tap import TAP_FORMAT, tap_arguments

if TYPE_CHECKING:
    from .live_video import LiveVideoConfig

logger = logging.getLogger("gamepilot.google_live")
EventSink = Callable[[dict[str, Any]], None]
GOOGLE_HOST = "generativelanguage.googleapis.com"
SERVICE_PATH = "/ws/google.ai.generativelanguage.v1beta.GenerativeService."
_RATE = re.compile(r"rate=(\d+)")


def friendly_google_error(message: str) -> str:
    """Translate common Google Live failures into a short, actionable Chinese message."""
    text = (message or "").strip()
    lowered = text.lower()
    if any(token in lowered for token in ("exceeded your current quota", "insufficient quota", "quota exceeded", "billing")):
        return (
            "当前配置是 Google Live：配额已用完或该 Key 未开通计费，"
            "请到 Google AI Studio / Cloud 检查额度；若要用 ModelBest 小钢炮，请在「设置 → 语音 → 双工模型」切换配置"
        )
    if any(token in lowered for token in ("resource_exhausted", "resource exhausted", "rate limit", "too many requests", "429")):
        return "Google Live 请求过于频繁或额度已用完，请稍后再试；持续失败请检查 Google 配额"
    if any(token in lowered for token in ("api key not valid", "invalid api key", "api_key_invalid", "permission denied", "unauthenticated", "unauthorized", "401", "403")):
        return "Google Live 鉴权失败：API Key 或短期令牌无效、过期或无权限"
    if ("model" in lowered and any(token in lowered for token in ("not found", "not supported", "unsupported", "does not exist", "404"))) or "model_not_found" in lowered:
        return "Google Live 模型不可用：当前模型名不存在或该账号无权使用，请在「设置 → 语音」更换模型"
    if any(token in lowered for token in ("goaway", "go away", "go_away")):
        return "Google Live 会话即将断开，请重新连接"
    if any(token in lowered for token in ("timeout", "timed out")):
        return "Google Live 连接超时，请检查网络后重试"
    if any(token in lowered for token in ("getaddrinfo", "name or service not known", "nodename nor servname", "connection refused", "connection reset", "network", "ssl", "certificate", "proxy")):
        return "Google Live 网络连接失败，请检查网络或代理后重试"
    if any(token in lowered for token in ("1011", "internal error", "service unavailable", "503")):
        return "Google Live 服务暂时不可用，请稍后重试"
    if any("\u4e00" <= char <= "\u9fff" for char in text):
        return text
    return "Google Live 服务返回错误，请稍后重试"


def is_google_live(base_url: str) -> bool:
    try:
        return urlsplit(base_url.strip()).hostname == GOOGLE_HOST
    except ValueError:
        return False


def build_google_live_url(base_url: str, token: str) -> str:
    """Use the standard key endpoint unless the configured URL explicitly selects constrained auth."""
    parsed = urlsplit(base_url.strip())
    if parsed.scheme not in {"http", "https", "ws", "wss"} or parsed.netloc != GOOGLE_HOST:
        raise ValueError("Google Live Base URL 必须使用 generativelanguage.googleapis.com")
    scheme = "wss" if parsed.scheme in {"https", "wss"} else "ws"
    path = parsed.path.rstrip("/")
    constrained = "BidiGenerateContentConstrained" in path
    if not path or not path.startswith(SERVICE_PATH):
        path = SERVICE_PATH + ("BidiGenerateContentConstrained" if constrained else "BidiGenerateContent")
    query = dict(parse_qsl(parsed.query, keep_blank_values=True))
    query.pop("key", None)
    query.pop("access_token", None)
    query["access_token" if constrained else "key"] = token
    return urlunsplit((scheme, parsed.netloc, path, urlencode(query, quote_via=quote, safe=""), ""))


def _clamp_axis(value: float) -> int:
    return round(max(-1.0, min(1.0, value)) * 32767)


def float32le_to_pcm16(pcm: bytes) -> bytes:
    """Convert the browser's Float32LE microphone chunks to Google's signed 16-bit PCM."""
    if not pcm or len(pcm) % 4:
        raise ValueError("Float32 PCM 长度无效")
    samples = array("f")
    samples.frombytes(pcm)
    if sys.byteorder != "little":
        samples.byteswap()
    out = array("h", (_clamp_axis(sample) for sample in samples))
    if sys.byteorder != "little":
        out.byteswap()
    return out.tobytes()


def _google_schema(value: Any) -> Any:
    if isinstance(value, list):
        return [_google_schema(item) for item in value]
    if not isinstance(value, dict):
        return value
    out: dict[str, Any] = {}
    for key, item in value.items():
        if key == "additionalProperties":
            continue
        if key == "type" and isinstance(item, str):
            out[key] = item.upper()
        elif key == "properties" and isinstance(item, dict):
            out[key] = {name: _google_schema(schema) for name, schema in item.items()}
        elif key == "items":
            out[key] = _google_schema(item)
        else:
            out[key] = item
    return out


def google_function_declarations(tools: list[dict[str, Any]]) -> list[dict[str, Any]]:
    declarations: list[dict[str, Any]] = []
    for wrapped in tools:
        function = wrapped.get("function")
        if not isinstance(function, dict) or not isinstance(function.get("name"), str):
            continue
        declaration: dict[str, Any] = {"name": function["name"]}
        if isinstance(function.get("description"), str):
            declaration["description"] = function["description"]
        if isinstance(function.get("parameters"), dict):
            declaration["parameters"] = _google_schema(function["parameters"])
        declaration["behavior"] = "NON_BLOCKING"
        declarations.append(declaration)
    return declarations


def google_setup_message(config: LiveVideoConfig) -> dict[str, Any]:
    # Imported lazily: live_video dispatches to this adapter and owns the shared provider-neutral tools.
    from .live_video import _session_tools

    model = config.model.strip()
    if not model.startswith("models/"):
        model = "models/" + model
    return {
        "setup": {
            "model": model,
            "generationConfig": {"responseModalities": ["AUDIO"]},
            "systemInstruction": {"parts": [{"text": config.system_prompt}]},
            "outputAudioTranscription": {},
            "realtimeInputConfig": {
                "automaticActivityDetection": {
                    "startOfSpeechSensitivity": "START_SENSITIVITY_LOW",
                    "endOfSpeechSensitivity": "END_SENSITIVITY_LOW",
                    "silenceDurationMs": 800,
                },
                # Real barge-in is confirmed by local speech recognition, never raw microphone energy.
                "activityHandling": "NO_INTERRUPTION",
            },
            "tools": [{"functionDeclarations": google_function_declarations(_session_tools(config))}],
        }
    }


def _audio_rate(mime_type: object) -> int:
    match = _RATE.search(mime_type) if isinstance(mime_type, str) else None
    rate = int(match.group(1)) if match else 24_000
    return rate if rate >= 8_000 else 24_000


def normalize_google_event(event: dict[str, Any]) -> list[dict[str, Any]]:
    """Translate BidiGenerateContent server messages to the existing GamePilot bridge."""
    payloads: list[dict[str, Any]] = []
    content = event.get("serverContent")
    if isinstance(content, dict):
        turn = content.get("modelTurn")
        parts = turn.get("parts") if isinstance(turn, dict) else None
        if isinstance(parts, list):
            for part in parts:
                if not isinstance(part, dict):
                    continue
                inline = part.get("inlineData", part.get("inline_data"))
                if not isinstance(inline, dict):
                    continue
                mime = inline.get("mimeType", inline.get("mime_type"))
                data = inline.get("data")
                if isinstance(data, str) and data and isinstance(mime, str) and mime.startswith("audio/"):
                    payloads.append(
                        {
                            "type": "audio",
                            "audioBase64": data,
                            "sampleRate": _audio_rate(mime),
                            "encoding": "pcm16le",
                        }
                    )
        transcript = content.get("outputTranscription")
        text = transcript.get("text") if isinstance(transcript, dict) else None
        if isinstance(text, str) and text:
            payloads.append({"type": "text", "text": text, "endOfTurn": False})
        if content.get("interrupted") is True:
            payloads.append({"type": "interrupted"})
        if content.get("turnComplete") is True:
            payloads.append({"type": "turn_completed"})
    error = event.get("error")
    if isinstance(error, dict):
        message = error.get("message")
        code = error.get("status", error.get("code"))
        payloads.append(
            {
                "type": "error",
                "code": str(code or "google_live_error"),
                "message": friendly_google_error(str(message or "Google Live 服务出错")),
            }
        )
    if event.get("goAway") is not None:
        payloads.append({"type": "error", "code": "go_away", "message": "Google 实时会话即将断开，请重新连接"})
    return payloads


def google_tool_event(call: dict[str, Any], fallback_id: str) -> dict[str, Any]:
    name = call.get("name")
    call_id = call.get("id")
    tool_id = call_id if isinstance(call_id, str) and call_id.strip() else fallback_id
    if not isinstance(name, str) or not name:
        return {"type": "tool_error", "toolCallId": tool_id, "message": "缺少工具名，未发送操作", "ok": False}
    arguments = call.get("args", {})
    if name == "tap_screen":
        try:
            arguments = tap_arguments(arguments)
        except ValueError as exc:
            return {
                "type": "tool_error",
                "toolCallId": tool_id,
                "toolName": name,
                "message": f"{exc}，未发送点击。{TAP_FORMAT}",
                "ok": False,
            }
    return {
        "type": "tool_call",
        "toolCallId": tool_id,
        "toolName": name,
        "arguments": json.dumps(arguments or {}, ensure_ascii=False, separators=(",", ":")),
        "ok": True,
    }


def google_tool_response(tool_call_id: str, name: str, content: str, *, scheduling: str = "INTERRUPT") -> dict[str, Any]:
    try:
        result = json.loads(content)
    except (TypeError, json.JSONDecodeError):
        result = content
    response = result if isinstance(result, dict) else {"result": result}
    return {
        "toolResponse": {
            "functionResponses": [
                {"id": tool_call_id, "name": name, "response": response, "scheduling": scheduling}
            ]
        }
    }


class GoogleLiveSession:
    """One Google Live WebSocket with the same synchronous interface as LiveVideoSession."""

    def __init__(self, config: LiveVideoConfig, emit: EventSink, *, session_id: str | None = None,
                 on_terminal: Callable[[str], None] | None = None) -> None:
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
        self._tool_lock = threading.Lock()
        self._tool_names: dict[str, str] = {}
        self._sequence = 0

    def emit(self, payload: dict[str, Any]) -> None:
        outgoing = {"sessionId": self.id, **payload}
        try:
            self._emit_raw(outgoing)
        except Exception:
            logger.exception("Google Live 事件推送失败")
        finally:
            if self._on_terminal is not None and payload.get("type") in {"closed", "error"}:
                self._on_terminal(self.id)

    def _redact_error(self, error: BaseException) -> str:
        message = str(error) or type(error).__name__
        token = self.config.api_key.strip()
        return message.replace(token, "<redacted>") if token else message

    def _safe_error(self, error: BaseException) -> str:
        return friendly_google_error(self._redact_error(error))

    def start(self, *, timeout: float = 35.0) -> None:
        if self._thread is not None:
            raise RuntimeError("Google Live 会话已经启动")
        self._thread = threading.Thread(target=self._thread_main, name=f"google-live-{self.id[:8]}", daemon=True)
        self._thread.start()
        if not self._ready.wait(timeout):
            self.stop(reason="connect_timeout")
            raise RuntimeError("Google Live 连接超时，请检查网络后重试")
        if self._start_error is not None:
            raise RuntimeError(str(self._start_error)) from self._start_error

    def _thread_main(self) -> None:
        try:
            asyncio.run(self._main())
        except BaseException as exc:
            message = self._safe_error(exc)
            logger.error("Google Live 线程异常: %s", self._redact_error(exc))
            if not self._ready.is_set():
                self._start_error = RuntimeError(message)
                self._ready.set()
            elif not self._closing:
                self.emit({"type": "error", "code": "worker_failed", "message": message})

    async def _main(self) -> None:
        remote_closed = False
        handled: deque[str] = deque(maxlen=200)
        try:
            token = self.config.api_key.strip()
            if not token:
                raise ValueError("Google Live 令牌不能为空")
            url = build_google_live_url(self.config.base_url, token)
            constrained = "BidiGenerateContentConstrained" in url
            logger.info("Google Live 连接 model=%s auth=%s", self.config.model, "ephemeral" if constrained else "api_key")
            async with websocket_connect(
                url, open_timeout=30.0, close_timeout=5.0, ping_interval=20.0, ping_timeout=20.0,
                max_size=128 * 1024 * 1024,
            ) as socket:
                self._socket = socket
                self._loop = asyncio.get_running_loop()
                await socket.send(json.dumps(google_setup_message(self.config), ensure_ascii=False))
                async for raw in socket:
                    try:
                        event = json.loads(raw)
                    except (TypeError, UnicodeDecodeError, json.JSONDecodeError):
                        continue
                    if not isinstance(event, dict):
                        continue
                    if "setupComplete" in event or event.get("setup_complete") is not None:
                        if not self._ready.is_set():
                            self._ready.set()
                            self.emit({"type": "ready", "remoteSessionId": ""})
                            logger.info("Google Live 会话已就绪 model=%s", self.config.model)
                        continue
                    if not self._ready.is_set():
                        errors = normalize_google_event(event)
                        if errors:
                            raise RuntimeError(str(errors[0].get("message") or "Google Live 会话创建前关闭"))
                        continue
                    content = event.get("serverContent")
                    if self._suppress_output.is_set():
                        if isinstance(content, dict) and (content.get("turnComplete") or content.get("interrupted")):
                            self._suppress_output.clear()
                        if isinstance(content, dict) and content.get("turnComplete"):
                            self.emit({"type": "turn_completed"})
                        continue
                    tool_call = event.get("toolCall")
                    if isinstance(tool_call, dict) and isinstance(tool_call.get("functionCalls"), list):
                        for call in tool_call["functionCalls"]:
                            if not isinstance(call, dict):
                                continue
                            self._sequence += 1
                            bridge = google_tool_event(call, f"google-call-{self._sequence}")
                            call_id = bridge.get("toolCallId")
                            if isinstance(call_id, str):
                                if call_id in handled:
                                    continue
                                handled.append(call_id)
                            ok = bridge.pop("ok", False)
                            name = bridge.get("toolName")
                            if ok and isinstance(call_id, str) and isinstance(name, str):
                                with self._tool_lock:
                                    self._tool_names[call_id] = name
                                self.emit(bridge)
                            else:
                                message = str(bridge.get("message") or "工具参数无效")
                                self.emit(bridge)
                                if isinstance(call_id, str) and isinstance(name, str):
                                    error = json.dumps(
                                        {"status": "error", "sent": False, "message": message}, ensure_ascii=False
                                    )
                                    await socket.send(json.dumps(
                                        google_tool_response(call_id, name, error, scheduling=self._tool_scheduling),
                                        ensure_ascii=False,
                                    ))
                        continue
                    payloads = normalize_google_event(event)
                    for payload in payloads:
                        self.emit(payload)
                        if payload.get("type") == "error":
                            remote_closed = True
                    if remote_closed:
                        break
        except BaseException as exc:
            if not self._ready.is_set():
                self._start_error = RuntimeError(self._safe_error(exc))
                self._ready.set()
            elif not self._closing and not remote_closed:
                self.emit({"type": "error", "code": "stream_failed", "message": self._safe_error(exc)})
        finally:
            self._socket = None
            if not self._ready.is_set():
                self._start_error = RuntimeError("Google Live 会话在创建前关闭")
                self._ready.set()
            if not self._closing and not remote_closed:
                self.emit({"type": "closed"})

    async def _send_input(self, pcm16: bytes, jpeg: bytes) -> None:
        socket = self._socket
        if socket is None:
            raise RuntimeError("Google Live 会话未就绪")
        self._suppress_output.clear()
        audio = base64.b64encode(pcm16).decode("ascii")
        await socket.send(json.dumps(
            {"realtimeInput": {"audio": {"data": audio, "mimeType": "audio/pcm;rate=16000"}}},
            separators=(",", ":"),
        ))
        if jpeg:
            await self._send_frame(jpeg)

    def send_audio_video(self, pcm: bytes, jpeg: bytes) -> None:
        if not jpeg and not self.config.dual_brain:
            raise ValueError("Google Live 需要 JPEG 画面")
        if len(jpeg) > 8 * 1_048_576:
            raise ValueError("实时音视频块过大")
        pcm16 = float32le_to_pcm16(pcm)
        loop = self._loop
        if self._socket is None or loop is None or loop.is_closed():
            raise RuntimeError("Google Live 会话未就绪")
        asyncio.run_coroutine_threadsafe(self._send_input(pcm16, jpeg), loop).result(timeout=5.0)

    async def _send_frame(self, jpeg: bytes) -> None:
        socket = self._socket
        if socket is None:
            raise RuntimeError("Google Live 会话未就绪")
        video = base64.b64encode(jpeg).decode("ascii")
        await socket.send(json.dumps(
            {"realtimeInput": {"video": {"data": video, "mimeType": "image/jpeg"}}},
            separators=(",", ":"),
        ))

    def send_frame(self, jpeg: bytes) -> None:
        """Push a fresh screenshot without waiting for the next audio chunk."""
        if not jpeg:
            raise ValueError("Google Live 需要 JPEG 画面")
        if len(jpeg) > 8 * 1_048_576:
            raise ValueError("实时音视频块过大")
        loop = self._loop
        if self._socket is None or loop is None or loop.is_closed():
            raise RuntimeError("Google Live 会话未就绪")
        asyncio.run_coroutine_threadsafe(self._send_frame(jpeg), loop).result(timeout=5.0)

    @property
    def _tool_scheduling(self) -> str:
        # Direct mode sends its own next-turn request with the post-action frame.
        return "SILENT" if self.config.dual_brain else "INTERRUPT"

    async def _send_turn(self, content: str, frame: str | None) -> None:
        socket = self._socket
        if socket is None or self._closing:
            raise RuntimeError("Google Live 会话未就绪")
        parts: list[dict[str, Any]] = []
        if frame:
            parts.append({"inlineData": {"data": frame, "mimeType": "image/jpeg"}})
        parts.append({"text": content})
        turn = {"role": "user", "parts": parts}
        self._suppress_output.clear()
        await socket.send(json.dumps({"clientContent": {"turns": [turn], "turnComplete": True}}, ensure_ascii=False))

    def send_turn(self, content: str, frame: str | None) -> None:
        loop = self._loop
        if self._closing or self._socket is None or loop is None or loop.is_closed():
            raise RuntimeError("Google Live 会话未就绪")
        asyncio.run_coroutine_threadsafe(self._send_turn(content, frame), loop).result(timeout=5.0)

    async def _send_tool_result(self, tool_call_id: str, name: str, content: str) -> None:
        socket = self._socket
        if socket is None:
            raise RuntimeError("Google Live 会话未就绪")
        message = google_tool_response(tool_call_id, name, content, scheduling=self._tool_scheduling)
        await socket.send(json.dumps(message, ensure_ascii=False, separators=(",", ":")))

    def send_tool_result(self, tool_call_id: str, content: str) -> None:
        with self._tool_lock:
            name = self._tool_names.pop(tool_call_id, None)
        if name is None:
            raise RuntimeError("Google 工具调用不存在或已完成")
        loop = self._loop
        if self._socket is None or loop is None or loop.is_closed():
            raise RuntimeError("Google Live 会话未就绪")
        asyncio.run_coroutine_threadsafe(self._send_tool_result(tool_call_id, name, content), loop).result(timeout=5.0)

    async def _send_task_notice(self, content: str) -> None:
        socket = self._socket
        if socket is None or self._closing:
            raise RuntimeError("Google Live 会话未就绪")
        await socket.send(json.dumps({"realtimeInput": {"text": content}}, ensure_ascii=False, separators=(",", ":")))

    def send_task_notice(self, _event_id: str, content: str) -> None:
        loop = self._loop
        if self._closing or self._socket is None or loop is None or loop.is_closed():
            raise RuntimeError("Google Live 会话未就绪")
        asyncio.run_coroutine_threadsafe(self._send_task_notice(content), loop).result(timeout=5.0)

    async def _interrupt_remote(self) -> None:
        socket = self._socket
        if socket is not None:
            # Client content interrupts generation even without appended turns.
            await socket.send(json.dumps({"clientContent": {"turns": [], "turnComplete": False}}, separators=(",", ":")))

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
                logger.debug("关闭 Google Live 会话失败", exc_info=True)
        thread = self._thread
        if thread is not None and thread is not threading.current_thread():
            thread.join(timeout=3.0)
