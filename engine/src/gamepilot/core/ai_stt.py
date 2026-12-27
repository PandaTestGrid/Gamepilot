"""AI 语音转文字（STT）：支持三种 OpenAI 兼容协议的语音识别。

- `openai`：`POST {base}/audio/transcriptions`（Whisper 等，multipart）；
- `deepseek`：`POST {base}/v1/tools/asr`（DeepSeek 官方 ASR，multipart）；
- `chat`：把 WAV 作为 `input_audio` 塞进 `/chat/completions`，让多模态对话模型听写
  （例如网关上可用的 `gemini/...` 模型）。
- `local`：本机 SenseVoiceSmall INT8（可选 `local-stt` 依赖，模型按需下载）。

音频只在本次请求里转发，不落盘；Key 由界面随请求传入，引擎不保存。
"""

from __future__ import annotations

import base64
import logging
import time
from typing import Any

import requests

from . import local_stt
from .ai_chat import chat_url
from .redact import redact_secrets

logger = logging.getLogger("gamepilot.core.ai_stt")

DEFAULT_TIMEOUT = (10.0, 120.0)
MAX_AUDIO_BYTES = 20 * 1024 * 1024
_CHAT_PATH = "/chat/completions"
_MODELS_PATH = "/models"


def _base_url(value: str) -> str:
    text = (value or "").strip().rstrip("/")
    if not text:
        raise RuntimeError("没有填写语音识别的 Base URL")
    if text.endswith(_CHAT_PATH) or text.endswith(_MODELS_PATH):
        return text.rsplit("/", 1)[0]
    return text


def transcriptions_url(base_url: str) -> str:
    return f"{_base_url(base_url)}/audio/transcriptions"


def deepseek_asr_url(base_url: str) -> str:
    base = _base_url(base_url).rstrip("/")
    if base.endswith("/v1"):
        return f"{base}/tools/asr"
    return f"{base}/v1/tools/asr"


def resolve_protocol(protocol: str, base_url: str, model: str) -> str:
    value = (protocol or "").strip().lower()
    if value in ("openai", "deepseek", "chat", "local"):
        return value
    # 协议没选或选自动时，模型名本身就是本地目录里的 spec：按本地识别处理
    if local_stt.is_local_model(model):
        return "local"
    model_l = (model or "").lower()
    base_l = (base_url or "").lower()
    if "whisper" in model_l or "transcribe" in model_l or "asr" in model_l:
        return "openai"
    if "deepseek.com" in base_l or "/tools/asr" in base_l:
        return "deepseek"
    return "chat"


def _auth_header(api_key: str) -> dict[str, str]:
    key = (api_key or "").strip()
    return {"Authorization": f"Bearer {key}"} if key else {}


def _json_or_error(response: Any, label: str) -> dict[str, Any]:
    if response.status_code >= 400:
        body = redact_secrets((getattr(response, "text", "") or "")[:400].strip())
        reason = getattr(response, "reason", "") or ""
        raise RuntimeError(f"{label}服务返回 {response.status_code}：{body or reason}")
    try:
        data = response.json()
    except ValueError as exc:
        raise RuntimeError(f"{label}服务返回了无法解析的内容（不是 JSON）") from exc
    if not isinstance(data, dict):
        raise RuntimeError(f"{label}服务返回了意外的 JSON 结构")
    return data


def _post_json(url: str, api_key: str, payload: dict[str, Any], label: str) -> dict[str, Any]:
    headers = {"Content-Type": "application/json", **_auth_header(api_key)}
    try:
        response = requests.post(url, headers=headers, json=payload, timeout=DEFAULT_TIMEOUT)
    except requests.RequestException as exc:
        raise RuntimeError(f"连不上{label}服务：{exc}") from exc
    return _json_or_error(response, label)


def _post_multipart(
    url: str,
    api_key: str,
    audio: bytes,
    fields: dict[str, str],
    label: str,
) -> dict[str, Any]:
    try:
        response = requests.post(
            url,
            headers=_auth_header(api_key),
            data=fields,
            files={"file": ("audio.wav", audio, "audio/wav")},
            timeout=DEFAULT_TIMEOUT,
        )
    except requests.RequestException as exc:
        raise RuntimeError(f"连不上{label}服务：{exc}") from exc
    return _json_or_error(response, label)


def _transcribe_openai(base_url: str, api_key: str, model: str, audio: bytes, language: str) -> str:
    fields = {"model": (model or "").strip() or "whisper-1", "response_format": "json"}
    if language:
        fields["language"] = language
    data = _post_multipart(transcriptions_url(base_url), api_key, audio, fields, "语音识别")
    return str(data.get("text") or "").strip()


def _transcribe_deepseek(base_url: str, api_key: str, audio: bytes) -> str:
    data = _post_multipart(deepseek_asr_url(base_url), api_key, audio, {}, "语音识别")
    return str(data.get("text") or "").strip()


def _transcribe_chat(
    base_url: str, api_key: str, model: str, audio: bytes, language: str
) -> str:
    instruction = (
        "Transcribe the speech in this audio verbatim. Reply with only the transcribed text, "
        "no quotes and no explanation."
    )
    if language:
        instruction += f" The speech language code is {language}."
    payload = {
        "model": (model or "").strip(),
        "messages": [
            {
                "role": "user",
                "content": [
                    {"type": "text", "text": instruction},
                    {
                        "type": "input_audio",
                        "input_audio": {
                            "data": base64.b64encode(audio).decode("ascii"),
                            "format": "wav",
                        },
                    },
                ],
            }
        ],
        "stream": False,
    }
    data = _post_json(chat_url(base_url), api_key, payload, "语音识别")
    choices = data.get("choices") or []
    message = (choices[0] or {}).get("message") if choices else {}
    content = message.get("content") if isinstance(message, dict) else ""
    if isinstance(content, list):
        content = "".join(
            str(part.get("text") or "")
            for part in content
            if isinstance(part, dict)
        )
    return str(content or "").strip()


def transcribe(
    *,
    base_url: str,
    api_key: str,
    model: str,
    audio: bytes,
    protocol: str = "auto",
    language: str = "",
) -> dict[str, Any]:
    if not audio:
        raise ValueError("音频为空")
    if len(audio) > MAX_AUDIO_BYTES:
        raise ValueError(f"录音太大（超过 {MAX_AUDIO_BYTES // (1024 * 1024)}MB），请缩短录音")
    resolved = resolve_protocol(protocol, base_url, model)
    started = time.perf_counter()
    if resolved == "local":
        spec = local_stt.model_spec(model)
        text = local_stt.transcribe(spec, audio, language=language)
        model_name = spec
    elif resolved == "chat":
        text = _transcribe_chat(base_url, api_key, model, audio, language)
        model_name = (model or "").strip()
    elif resolved == "deepseek":
        text = _transcribe_deepseek(base_url, api_key, audio)
        model_name = (model or "").strip()
    else:
        text = _transcribe_openai(base_url, api_key, model, audio, language)
        model_name = (model or "").strip()
    return {
        "text": text,
        "protocol": resolved,
        "model": model_name,
        "ms": round((time.perf_counter() - started) * 1000, 1),
    }
