"""`jev_client`：请求体、鉴权头、响应解析、错误文案（mock urlopen，不发真实网络）。"""

from __future__ import annotations

import io
import json
import urllib.error
from typing import Any

import pytest

from gamepilot.jev.client import (
    DEFAULT_BASE_URL,
    TEST_QUESTIONS,
    TIMEOUT_SECONDS,
    JevClient,
    JevClientError,
    build_request,
    normalize_provider,
    normalize_questions,
    parse_response,
)
from gamepilot.jev.client import test_provider as probe_provider

_STATE: dict[str, Any] = {"goal": "打败敌人", "step": 3, "elements": [], "last_action": None}
_QUESTIONS: list[dict[str, Any]] = [
    {
        "id": "next_action",
        "type": "choice",
        "instructions": "选动作",
        "options": [{"value": "a1", "label": "点击开始"}, {"value": "a2", "label": "等待"}],
    }
]


class _FakeResponse:
    def __init__(self, body: bytes) -> None:
        self._body = body

    def read(self, size: int = -1) -> bytes:
        return self._body if size < 0 else self._body[:size]

    def __enter__(self) -> _FakeResponse:
        return self

    def __exit__(self, *exc: object) -> bool:
        return False


def _urlopen(monkeypatch: pytest.MonkeyPatch, *, body: Any = None, error: BaseException | None = None) -> dict[str, Any]:
    captured: dict[str, Any] = {}

    def fake_urlopen(request: Any, timeout: float | None = None) -> _FakeResponse:
        captured["request"] = request
        captured["timeout"] = timeout
        if error is not None:
            raise error
        raw = body if isinstance(body, bytes) else json.dumps(body).encode("utf-8")
        return _FakeResponse(raw)

    monkeypatch.setattr("gamepilot.jev.client.urllib.request.urlopen", fake_urlopen)
    return captured


def _provider(**overrides: str) -> dict[str, str]:
    payload = {"baseUrl": "https://example.test/v1/systemone", "model": "jev-test", "apiKey": "secret-key"}
    payload.update(overrides)
    return payload


def test_provider_defaults_and_validation() -> None:
    assert normalize_provider({"model": "m", "apiKey": "k"})["baseUrl"] == DEFAULT_BASE_URL
    assert normalize_provider(_provider()) == _provider()
    with pytest.raises(JevClientError, match="model"):
        normalize_provider({"baseUrl": "https://x", "apiKey": "k"})
    with pytest.raises(JevClientError, match="API Key"):
        normalize_provider({"baseUrl": "https://x", "model": "m"})
    with pytest.raises(JevClientError, match="http"):
        normalize_provider({"baseUrl": "ftp://x", "model": "m", "apiKey": "k"})
    with pytest.raises(JevClientError, match="provider 参数"):
        normalize_provider("nope")


def test_repr_hides_api_key() -> None:
    client = JevClient(_provider())
    assert "secret-key" not in repr(client)
    assert "jev-test" in repr(client)


def test_build_request_rejects_empty_questions() -> None:
    with pytest.raises(JevClientError, match="questions 不能为空"):
        build_request("jev-test", _STATE, [])


def test_complete_posts_system_one_request(monkeypatch: pytest.MonkeyPatch) -> None:
    captured = _urlopen(
        monkeypatch,
        body={"model": "jev-test", "answers": [{"questionId": "next_action", "value": "hit", "confidence": 0.92}]},
    )
    result = JevClient(_provider()).complete(_STATE, _QUESTIONS)
    request = captured["request"]
    assert request.full_url == "https://example.test/v1/systemone"
    assert request.method == "POST"
    assert request.get_header("Authorization") == "Bearer secret-key"
    assert request.get_header("Content-type") == "application/json"
    assert captured["timeout"] == TIMEOUT_SECONDS
    payload = json.loads(request.data.decode("utf-8"))
    assert payload == build_request("jev-test", _STATE, _QUESTIONS)
    assert isinstance(payload["questions"], dict), "System One 的 questions 必须是字典"
    assert set(payload["questions"]) == {"next_action"}
    assert "id" not in payload["questions"]["next_action"]
    assert result.answers[0].value == "hit"
    assert result.answers[0].confidence == 0.92


def test_default_base_url_is_used_when_missing(monkeypatch: pytest.MonkeyPatch) -> None:
    captured = _urlopen(monkeypatch, body={"answers": []})
    JevClient({"model": "m", "apiKey": "k"}).complete(_STATE, _QUESTIONS)
    assert captured["request"].full_url == DEFAULT_BASE_URL


def test_parse_list_answers_and_camel_usage() -> None:
    result = parse_response(
        {
            "model": "jev-real",
            "answers": [
                {"questionId": "next_action", "value": "hit", "confidence": 0.9},
                {"questionId": "danger", "answer": "yes", "probability": 0.7},
            ],
            "usage": {"inputTokens": 120, "outputTokens": 8},
        },
        fallback_model="fallback",
    )
    assert result.model == "jev-real"
    assert [answer.value for answer in result.answers] == ["hit", "yes"]
    assert result.answer_for("danger").confidence == 0.7  # type: ignore[union-attr]
    assert result.usage == {"inputTokens": 120, "outputTokens": 8}
    assert result.max_confidence() == 0.9


def test_parse_mapping_answers_and_snake_usage() -> None:
    result = parse_response(
        {
            "answers": {"danger": {"answer": "no", "probability": 0.2}},
            "usage": {"prompt_tokens": 11, "completion_tokens": 3},
        },
        fallback_model="fallback",
    )
    assert result.model == "fallback"
    assert result.answer_for("danger").value == "no"  # type: ignore[union-attr]
    assert result.usage == {"inputTokens": 11, "outputTokens": 3}


def test_parse_typesafe_noul_and_score_shapes() -> None:
    """TypeSafe 真实响应：noul 用 `noul` 概率、score 用 `score`，没有 value/choice。"""
    result = parse_response(
        {
            "answers": {
                "danger": {"type": "noul", "noul": 0.91},
                "urgency": {"type": "score", "score": 2, "confidence": 0.8},
            }
        }
    )
    danger = result.answer_for("danger")
    assert danger is not None and danger.value == "yes" and danger.confidence == 0.91
    urgency = result.answer_for("urgency")
    assert urgency is not None and urgency.value == "2.0" and urgency.confidence == 0.8


def test_parse_missing_confidence_defaults_to_zero() -> None:
    result = parse_response({"answers": {"q": {"value": "x"}}})
    assert result.answer_for("q").confidence == 0.0  # type: ignore[union-attr]


def test_parse_rejects_invalid_answers_shape() -> None:
    with pytest.raises(JevClientError, match="answers"):
        parse_response({"answers": "bad"})


def test_normalize_questions_converts_list_to_dict() -> None:
    normalized = normalize_questions([{"id": "ping", "type": "noul", "instructions": "ok"}])
    assert normalized == {"ping": {"type": "noul", "instructions": "ok"}}
    # 已经是字典：以 key 为准，内层 id 不发给服务端
    assert normalize_questions({"b": {"id": "ignored", "type": "noul"}}) == {"b": {"type": "noul"}}
    # 内部 options 列表 → TypeSafe criteria 映射
    assert normalize_questions(_QUESTIONS) == {
        "next_action": {
            "type": "choice",
            "instructions": "选动作",
            "criteria": {"a1": "点击开始", "a2": "等待"},
        }
    }
    # 已经是 criteria 的服务端写法原样保留
    assert normalize_questions({"q": {"type": "choice", "criteria": {"a": "A"}}}) == {
        "q": {"type": "choice", "criteria": {"a": "A"}}
    }
    with pytest.raises(JevClientError, match="缺少 id"):
        normalize_questions([{"type": "noul"}])
    with pytest.raises(JevClientError, match="questions 必须是对象"):
        normalize_questions("nope")


def test_http_error_is_readable_and_hides_key(monkeypatch: pytest.MonkeyPatch) -> None:
    error = urllib.error.HTTPError(
        "https://example.test/v1/systemone",
        401,
        "Unauthorized",
        None,
        io.BytesIO(b'{"error":"bad key"}'),
    )
    _urlopen(monkeypatch, error=error)
    with pytest.raises(JevClientError) as excinfo:
        JevClient(_provider()).complete(_STATE, _QUESTIONS)
    message = str(excinfo.value)
    assert "401" in message
    assert "bad key" in message
    assert "secret-key" not in message


def test_network_error_is_readable(monkeypatch: pytest.MonkeyPatch) -> None:
    _urlopen(monkeypatch, error=urllib.error.URLError("dns fail"))
    with pytest.raises(JevClientError, match="连不上 Jev 服务"):
        JevClient(_provider()).complete(_STATE, _QUESTIONS)


def test_timeout_is_readable(monkeypatch: pytest.MonkeyPatch) -> None:
    _urlopen(monkeypatch, error=TimeoutError("timed out"))
    with pytest.raises(JevClientError, match="超时"):
        JevClient(_provider()).complete(_STATE, _QUESTIONS)


def test_invalid_json_is_readable(monkeypatch: pytest.MonkeyPatch) -> None:
    _urlopen(monkeypatch, body=b"<html>not json</html>")
    with pytest.raises(JevClientError, match="无法解析的 JSON"):
        JevClient(_provider()).complete(_STATE, _QUESTIONS)


def test_non_object_json_is_rejected(monkeypatch: pytest.MonkeyPatch) -> None:
    _urlopen(monkeypatch, body=b"[]")
    with pytest.raises(JevClientError, match="必须是对象"):
        JevClient(_provider()).complete(_STATE, _QUESTIONS)


def test_test_provider_sends_minimal_noul_question(monkeypatch: pytest.MonkeyPatch) -> None:
    captured = _urlopen(
        monkeypatch,
        body={"model": "jev-test", "answers": [], "usage": {"inputTokens": 9, "outputTokens": 2}},
    )
    result = probe_provider(_provider())
    assert result == {"ok": True, "model": "jev-test", "inputTokens": 9, "outputTokens": 2}
    payload = json.loads(captured["request"].data.decode("utf-8"))
    assert payload["questions"] == {"ping": {"type": "noul", "instructions": "只回答 ok，不需要解释。"}}
    assert TEST_QUESTIONS[0]["type"] == "noul"
    assert payload["state"]["elements"] == []
