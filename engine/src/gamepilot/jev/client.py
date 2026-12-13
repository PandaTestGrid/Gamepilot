"""Jev（TypeSafe System One）HTTP 客户端：`POST {model, state, questions}`。

- 只用标准库 `urllib.request`（不新增第三方依赖），超时 15s；
- API Key 只放进 `Authorization: Bearer` 头：**不写日志、不进异常文案、不落盘**
  （`__repr__` 里也不带 key）；
- 请求/响应形状见 `docs/rpc.md` 的「jev.*」一节。`questions` 必须是
  **`{questionId: {type, ...}}` 字典**（服务端 `DecisionsRequestBody` 的要求；本模块也接受
  内部列表写法并转换）。响应解析对两种常见写法都兼容：`answers` 可以是列表或映射，
  `usage` 同时接受 camelCase / snake_case。

本模块只做 HTTP + 解析，**不含**运行循环（在 `sessions/jev_runtime.py`）和落盘
（在 `jev_store.py`）。
"""

from __future__ import annotations

import json
import urllib.error
import urllib.request
from dataclasses import dataclass
from typing import Any

#: 默认 Jev 网关（前端设置里可以改 baseUrl）
DEFAULT_BASE_URL = "https://tokenapi.happyelements.net/v1/systemone"
#: 单次决策/连通性测试的 HTTP 超时（秒）
TIMEOUT_SECONDS = 15.0
#: 错误文案里最多带多少服务端响应体（不把整页 HTML 塞进 RPC 错误）
MAX_ERROR_BODY = 400

#: 连通性测试用的最小问题（noul 不需要任何画面元素）
TEST_STATE: dict[str, Any] = {"goal": "连通性检查", "step": 0, "elements": [], "last_action": None}
TEST_QUESTIONS: list[dict[str, Any]] = [
    {"id": "ping", "type": "noul", "instructions": "只回答 ok，不需要解释。"}
]

#: 响应里 answer 值的候选字段（不同网关版本命名不一）
_VALUE_KEYS = ("value", "answer", "choice", "text", "selection")
#: 响应里答案 id 的候选字段
_ID_KEYS = ("questionId", "question_id", "id", "question")
#: 响应里置信度/概率的候选字段
_CONFIDENCE_KEYS = ("confidence", "probability", "score")


class JevClientError(RuntimeError):
    """Jev 请求/协议错误；文案面向用户，绝不包含 API Key。"""


@dataclass(frozen=True)
class JevAnswer:
    """一个问题的答案（已规范化成同一形状）。"""

    question_id: str
    value: str
    confidence: float


@dataclass(frozen=True)
class JevResult:
    """一次决策的解析结果。"""

    model: str
    answers: tuple[JevAnswer, ...]
    usage: dict[str, int]

    def answer_for(self, question_id: str) -> JevAnswer | None:
        for answer in self.answers:
            if answer.question_id == question_id:
                return answer
        return None

    def max_confidence(self) -> float:
        return max((answer.confidence for answer in self.answers), default=0.0)


def normalize_provider(provider: object) -> dict[str, str]:
    """校验并补齐 provider：`{baseUrl, model, apiKey}`（baseUrl 空 = 用默认网关）。"""
    if not isinstance(provider, dict):
        raise JevClientError("缺少 provider 参数（需要对象）")
    base_url = str(provider.get("baseUrl") or "").strip().rstrip("/")
    model = str(provider.get("model") or "").strip()
    api_key = str(provider.get("apiKey") or "").strip()
    if not base_url:
        base_url = DEFAULT_BASE_URL
    if not base_url.startswith(("http://", "https://")):
        raise JevClientError(f"Jev baseUrl 必须是 http(s) 地址，收到：{base_url!r}")
    if not model:
        raise JevClientError("缺少 Jev 模型名（provider.model）")
    if not api_key:
        raise JevClientError("缺少 Jev API Key（provider.apiKey）")
    return {"baseUrl": base_url, "model": model, "apiKey": api_key}


def normalize_questions(questions: object) -> dict[str, dict[str, Any]]:
    """把问题规范成 TypeSafe System One 要求的 **字典**：`{questionId: {type, ...}}`。

    接受本仓库内部常用的列表写法 `[{id, type, ...}]`（转成字典并去掉内部 `id` 字段），
    也接受已经是字典的写法（同样去掉内层 `id`，以 key 为准）。
    """
    if isinstance(questions, dict):
        items: list[tuple[str, object]] = [(str(key), value) for key, value in questions.items()]
    elif isinstance(questions, list):
        items = []
        for index, question in enumerate(questions):
            if not isinstance(question, dict):
                raise JevClientError(f"questions[{index}] 必须是对象")
            question_id = question.get("id")
            if not isinstance(question_id, str) or not question_id.strip():
                raise JevClientError(f"questions[{index}] 缺少 id")
            items.append((question_id.strip(), question))
    else:
        raise JevClientError("questions 必须是对象（questionId → 问题）或数组")
    normalized: dict[str, dict[str, Any]] = {}
    for question_id, question in items:
        if not isinstance(question, dict):
            raise JevClientError(f"问题「{question_id}」必须是对象")
        clean = {key: value for key, value in question.items() if key not in ("id", "options")}
        if clean.get("type") == "choice" and "criteria" not in clean:
            options = question.get("options")
            if isinstance(options, dict):
                clean["criteria"] = {str(key): str(value) for key, value in options.items()}
            elif isinstance(options, list):
                # 内部写法：[{value,label}] → TypeSafe 的 criteria 映射（key 是选项名，value 是说明）
                criteria: dict[str, str] = {}
                for item in options:
                    if isinstance(item, dict):
                        key = str(item.get("value") or "").strip()
                        label = str(item.get("label") or key)
                    else:
                        key = str(item).strip()
                        label = key
                    if not key:
                        raise JevClientError(f"问题「{question_id}」的选项缺少 value")
                    criteria[key] = label
                clean["criteria"] = criteria
            if not clean["criteria"]:
                raise JevClientError(f"问题「{question_id}」是 choice，但没有选项")
        normalized[question_id] = clean
    return normalized


def build_request(
    model: str,
    state: dict[str, Any],
    questions: object,
) -> dict[str, Any]:
    """TypeSafe System One 请求体（`questions` 是字典；纯函数，测试直接断言它）。"""
    normalized = normalize_questions(questions)
    if not normalized:
        raise JevClientError("questions 不能为空：至少需要一个动作选择或判断问题")
    return {"model": model, "state": state, "questions": normalized}


class JevClient:
    """一个 provider 的 Jev 客户端（每次 `jev.run.start` 在内存里新建一份）。"""

    def __init__(self, provider: object) -> None:
        config = normalize_provider(provider)
        self.base_url = config["baseUrl"]
        self.model = config["model"]
        self._api_key = config["apiKey"]

    def __repr__(self) -> str:  # 防止调试打印时把 key 带进日志
        return f"JevClient(base_url={self.base_url!r}, model={self.model!r})"

    def complete(self, state: dict[str, Any], questions: object) -> JevResult:
        """发一次决策请求并解析结果；网络/协议错误抛中文 `JevClientError`。"""
        payload = build_request(self.model, state, questions)
        raw = self._post(payload)
        return parse_response(raw, fallback_model=self.model)

    def _post(self, payload: dict[str, Any]) -> dict[str, Any]:
        body = json.dumps(payload, ensure_ascii=False, allow_nan=False).encode("utf-8")
        request = urllib.request.Request(
            self.base_url,
            data=body,
            method="POST",
            headers={
                "Content-Type": "application/json",
                "Accept": "application/json",
                "Authorization": f"Bearer {self._api_key}",
            },
        )
        try:
            with urllib.request.urlopen(request, timeout=TIMEOUT_SECONDS) as response:
                raw = response.read()
        except urllib.error.HTTPError as error:
            detail = _http_error_detail(error)
            raise JevClientError(f"Jev 服务返回 {error.code}：{detail or error.reason}") from error
        except urllib.error.URLError as error:
            reason = getattr(error, "reason", None) or str(error)
            raise JevClientError(f"连不上 Jev 服务：{reason}") from error
        except TimeoutError as error:
            raise JevClientError(f"Jev 请求超时（{TIMEOUT_SECONDS:g}s）") from error
        except OSError as error:
            raise JevClientError(f"Jev 请求失败：{error}") from error
        try:
            data = json.loads(raw.decode("utf-8"))
        except (UnicodeDecodeError, ValueError) as error:
            raise JevClientError("Jev 服务返回了无法解析的 JSON") from error
        if not isinstance(data, dict):
            raise JevClientError("Jev 服务返回的 JSON 必须是对象")
        return data


def test_provider(provider: object) -> dict[str, Any]:
    """`jev.test` 的实现：发一个最小 noul 问题，返回 `{ok, model, inputTokens, outputTokens}`。"""
    result = JevClient(provider).complete(TEST_STATE, TEST_QUESTIONS)
    return {
        "ok": True,
        "model": result.model,
        "inputTokens": int(result.usage.get("inputTokens", 0)),
        "outputTokens": int(result.usage.get("outputTokens", 0)),
    }


def parse_response(payload: dict[str, Any], *, fallback_model: str = "") -> JevResult:
    """把服务端响应规范成 `JevResult`。

    兼容两种 `answers` 写法：列表或 `{questionId: {...}}` 映射；单个答案缺
    `confidence` 时按 0 处理（运行循环的置信度闸门会因此拒绝执行，而不是猜）。
    """
    model = payload.get("model")
    if not isinstance(model, str) or not model.strip():
        model = fallback_model
    answers = _parse_answers(payload.get("answers"))
    return JevResult(model=model, answers=tuple(answers), usage=_parse_usage(payload.get("usage")))


def _parse_answers(raw: object) -> list[JevAnswer]:
    if raw is None:
        return []
    if isinstance(raw, dict):
        items: list[tuple[str, object]] = list(raw.items())
    elif isinstance(raw, list):
        items = []
        for item in raw:
            if not isinstance(item, dict):
                continue
            question_id = _first_str(item, _ID_KEYS)
            if question_id:
                items.append((question_id, item))
    else:
        raise JevClientError("Jev 响应的 answers 必须是数组或对象")
    answers: list[JevAnswer] = []
    for question_id, item in items:
        if isinstance(item, dict):
            answer_type = str(item.get("type") or "")
            value = _first_str(item, _VALUE_KEYS)
            confidence = _first_float(item, _CONFIDENCE_KEYS)
            if answer_type == "noul":
                probability = _first_float(item, ("noul", "probability"))
                if value is None:
                    value = "yes" if probability >= 0.5 else "no"
                if confidence <= 0.0:
                    confidence = probability
            elif answer_type == "score" and value is None:
                score = _first_float(item, ("score", "value"))
                value = str(score)
                if confidence <= 0.0:
                    confidence = _first_float(item, ("confidence",))
        elif isinstance(item, str):
            value = item
            confidence = 0.0
        else:
            continue
        if not question_id or value is None:
            continue
        answers.append(JevAnswer(question_id=str(question_id), value=value, confidence=confidence))
    return answers


def _parse_usage(raw: object) -> dict[str, int]:
    if not isinstance(raw, dict):
        return {}
    usage: dict[str, int] = {}
    input_tokens = _first_int(raw, ("inputTokens", "input_tokens", "prompt_tokens", "promptTokens"))
    output_tokens = _first_int(raw, ("outputTokens", "output_tokens", "completion_tokens", "completionTokens"))
    if input_tokens is not None:
        usage["inputTokens"] = input_tokens
    if output_tokens is not None:
        usage["outputTokens"] = output_tokens
    return usage


def _first_str(payload: dict[str, Any], keys: tuple[str, ...]) -> str | None:
    for key in keys:
        value = payload.get(key)
        if isinstance(value, str) and value.strip():
            return value.strip()
    return None


def _first_float(payload: dict[str, Any], keys: tuple[str, ...]) -> float:
    for key in keys:
        value = payload.get(key)
        if isinstance(value, bool) or not isinstance(value, (int, float)):
            continue
        number = float(value)
        if number == number and number not in (float("inf"), float("-inf")):
            return number
    return 0.0


def _first_int(payload: dict[str, Any], keys: tuple[str, ...]) -> int | None:
    for key in keys:
        value = payload.get(key)
        if isinstance(value, bool) or not isinstance(value, (int, float)):
            continue
        try:
            return int(value)
        except (OverflowError, ValueError):
            continue
    return None


def _http_error_detail(error: urllib.error.HTTPError) -> str:
    """读一点错误响应体（只用于给人看的文案，不碰请求头/Key）。"""
    try:
        raw = error.read(MAX_ERROR_BODY)
    except Exception:
        return ""
    try:
        return raw.decode("utf-8", errors="replace").strip()
    except Exception:
        return ""


__all__ = [
    "DEFAULT_BASE_URL",
    "MAX_ERROR_BODY",
    "TEST_QUESTIONS",
    "TEST_STATE",
    "TIMEOUT_SECONDS",
    "JevAnswer",
    "JevClient",
    "JevClientError",
    "JevResult",
    "build_request",
    "normalize_provider",
    "normalize_questions",
    "parse_response",
    "test_provider",
]
