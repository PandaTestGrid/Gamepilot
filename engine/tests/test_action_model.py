"""游戏操作模型：URL / 消息构建（llamacpp + vllm）/ 非流式请求。"""

from __future__ import annotations

from typing import Any

import pytest

from gamepilot.core import action_model


def test_chat_url_accepts_base_or_full_endpoint() -> None:
    assert action_model.chat_url("http://127.0.0.1:8001/v1") == "http://127.0.0.1:8001/v1/chat/completions"
    assert (
        action_model.chat_url("http://127.0.0.1:8001/v1/chat/completions")
        == "http://127.0.0.1:8001/v1/chat/completions"
    )


def test_build_messages_llamacpp_ends_with_user() -> None:
    messages = action_model.build_messages(
        system="sys",
        history=[{"image": "AAA", "action": "<|action_start|>0 0 0 ; ; ; ; ; ;<|action_end|>"}],
        image="BBB",
        mode="llamacpp",
    )
    assert [m["role"] for m in messages] == ["system", "user", "assistant", "user"]
    assert messages[-1]["role"] == "user"
    assert messages[-1]["content"][0] == {"type": "text", "text": "current game screen"}
    assert messages[-1]["content"][1]["image_url"]["url"] == "data:image/jpeg;base64,BBB"


def test_build_messages_vllm_ends_with_assistant_prefix() -> None:
    messages = action_model.build_messages(system="sys", history=[], image="BBB", mode="vllm")
    assert messages[-1]["role"] == "assistant"
    assert messages[-1]["content"] == "<think>\n\n</think>"


def test_build_payload_llamacpp_has_no_vllm_extensions() -> None:
    payload = action_model.build_payload(model="gamescaling", messages=[], mode="llamacpp", temperature=None, max_tokens=None)
    assert payload["stop"] == ["<|action_end|>"]
    assert payload["temperature"] == 1.0
    assert payload["max_tokens"] == 512
    assert "continue_final_message" not in payload


def test_build_payload_vllm_sets_extensions() -> None:
    payload = action_model.build_payload(model="gamescaling", messages=[], mode="vllm", temperature=0.8, max_tokens=128)
    assert payload["continue_final_message"] is True
    assert payload["add_generation_prompt"] is False
    assert payload["skip_special_tokens"] is False
    assert payload["temperature"] == 0.8
    assert payload["max_tokens"] == 128


def test_predict_returns_content(monkeypatch: pytest.MonkeyPatch) -> None:
    class FakeResponse:
        status_code = 200
        text = ""

        def json(self) -> dict[str, Any]:
            return {"choices": [{"message": {"content": "\n\n<|action_start|>1 2 0 ; A ; ; ; ; ;"}}]}

    monkeypatch.setattr(action_model.requests, "post", lambda *_args, **_kwargs: FakeResponse())
    content = action_model.predict(
        base_url="http://127.0.0.1:8001/v1",
        api_key="EMPTY",
        model="gamescaling",
        messages=[],
        mode="llamacpp",
    )
    assert "<|action_start|>" in content


def test_predict_reports_http_error(monkeypatch: pytest.MonkeyPatch) -> None:
    class ErrorResponse:
        status_code = 400
        text = '{"error":"continue_final_message and add_generation_prompt"}'

    monkeypatch.setattr(action_model.requests, "post", lambda *_args, **_kwargs: ErrorResponse())
    with pytest.raises(RuntimeError) as raised:
        action_model.predict(base_url="http://x/v1", api_key="", model="gamescaling", messages=[], mode="llamacpp")
    assert "400" in str(raised.value)
