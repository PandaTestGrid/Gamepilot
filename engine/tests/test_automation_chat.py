"""Wire checks for direct actions and JSON verification. No external network calls."""

from __future__ import annotations

import json
import threading
from collections.abc import Callable, Iterator
from typing import Any
from unittest.mock import Mock

import pytest
import requests

from gamepilot.core import ai_chat
from gamepilot.rpc import ai


class Reply:
    status_code = 200
    reason = "OK"
    text = ""

    def __init__(self, body: Any = None, lines: tuple[str, ...] | None = None) -> None:
        self.headers = {"Content-Type": "application/json" if lines is None else "text/event-stream"}
        self.body = body
        self.lines = lines
        self.closed = False

    def __enter__(self) -> Reply:
        return self

    def __exit__(self, *_: Any) -> None:
        self.closed = True

    def iter_lines(self, **_: Any) -> Iterator[bytes]:
        for line in self.lines or ():
            yield line.encode("utf-8")

    def json(self) -> Any:
        return self.body


def _sse(content: str) -> str:
    delta = {"content": content, "reasoning_content": "private"}
    return "data: " + json.dumps({"choices": [{"delta": delta}]}, ensure_ascii=False)


def _json(content: str) -> dict[str, Any]:
    return {
        "usage": {"total_tokens": 123},
        "choices": [{"finish_reason": "stop", "message": {"content": content, "reasoning_content": "private"}}],
    }


@pytest.fixture
def post(monkeypatch: pytest.MonkeyPatch) -> Mock:
    mock = Mock(return_value=Reply(_json('{"task_completed":true}')))
    monkeypatch.setattr(requests, "post", mock)
    return mock


def _call(mode: str, callback: Mock, **kwargs: Any) -> dict[str, Any]:
    return ai_chat.stream_chat(
        base_url=kwargs.pop("base_url", "https://gateway.example/v1"),
        api_key="example",
        model="vision",
        messages=[{"role": "user", "content": "hello"}],
        on_delta=callback,
        automation_mode=mode,
        **kwargs,
    )


@pytest.mark.parametrize("host", ["api.openai.com", "api.deepseek.com"])
def test_prefill_profile_warms_prefix_without_tools_or_json(post: Mock, host: str) -> None:
    callback = Mock()
    post.return_value = Reply(_json("ok"))
    result = _call("prefill", callback, base_url=f"https://{host}/v1", tools=[{"type": "function"}], tool_choice="required")
    body = post.call_args.kwargs["json"]
    assert body["stream"] is False and body["max_tokens"] == 1
    assert "response_format" not in body and "stream_options" not in body
    assert "tools" not in body and "tool_choice" not in body
    if host == "api.deepseek.com":
        assert body["thinking"] == {"type": "disabled"}
        assert "reasoning_effort" not in body
    else:
        assert body["reasoning_effort"] == "none"
    callback.assert_not_called()
    assert result["content"] == "ok" and result["toolCalls"] == []


def test_prefill_rejects_streamed_reply_and_tool_call(post: Mock) -> None:
    callback = Mock()
    post.return_value = Reply(lines=("data: [DONE]",))
    with pytest.raises(RuntimeError, match="非流式"):
        _call("prefill", callback)
    post.return_value = Reply({"choices": [{"message": {"content": "", "tool_calls": [{"id": "x"}]}}]})
    with pytest.raises(RuntimeError, match="工具调用"):
        _call("prefill", callback)
    callback.assert_not_called()


@pytest.mark.parametrize(("mode", "tokens"), [("fast", 768), ("reflect", 6144), ("rescue", 512)])
@pytest.mark.parametrize("host", ["api.openai.com", "gateway.example", "api.deepseek.com", "api.deepseek.com.example"])
def test_wire_profiles_override_legacy_options(post: Mock, mode: str, tokens: int, host: str) -> None:
    callback = Mock()
    result = _call(
        mode,
        callback,
        base_url=f"https://{host}/v1",
        max_tokens=9999,
        reasoning_effort="high",
        tools=[{"type": "function"}],
        tool_choice="required",
        temperature=0.2,
    )
    post.assert_called_once()
    assert post.call_args.args == (f"https://{host}/v1/chat/completions",)
    options = post.call_args.kwargs
    body = options["json"]
    assert body["stream"] is options["stream"] is (mode == "fast")
    assert body["max_tokens"] == tokens
    assert body["temperature"] == 0.2
    assert "tools" not in body and "tool_choice" not in body and "automationMode" not in body
    assert options["allow_redirects"] is False
    if host == "api.deepseek.com":
        assert body["thinking"] == {"type": "enabled" if mode == "reflect" else "disabled"}
        assert body.get("reasoning_effort") == ("low" if mode == "reflect" else None)
    else:
        assert "thinking" not in body
        assert body["reasoning_effort"] == ("low" if mode == "reflect" else "none")
    if mode == "fast":
        assert body["stream_options"] == {"include_usage": True}
        assert "response_format" not in body
        callback.assert_called_once_with('{"task_completed":true}', "")
    else:
        assert options["headers"]["Accept"] == "application/json"
        assert body["response_format"] == {"type": "json_object"}
        assert "stream_options" not in body
        callback.assert_not_called()
    assert result == {
        "content": '{"task_completed":true}',
        "usage": {"total_tokens": 123},
        "reasoning": "",
        "toolCalls": [],
        "finishReason": "stop",
    }
    assert post.return_value.closed


def test_fast_stream_has_only_real_content_and_usage(post: Mock) -> None:
    post.return_value = Reply(
        lines=(
            ": heartbeat",
            'data: {"choices":[{"delta":{"reasoning":"private"}}]}',
            _sse('say "测试"\n'),
            _sse('done "end"'),
            'data: {"choices":[],"usage":{"total_tokens":27}}',
            "data: [DONE]",
        )
    )
    callback = Mock()
    result = _call("fast", callback)
    assert [call.args for call in callback.call_args_list] == [('say "测试"\n', ""), ('done "end"', "")]
    assert result["content"] == 'say "测试"\ndone "end"'
    assert result["reasoning"] == ""
    assert result["usage"] == {"total_tokens": 27}


@pytest.mark.parametrize(
    "ending",
    [
        (),
        ('data: {"error":{"message":"stream error"}}',),
        ('data: {"broken":',),
        ('data: {"choices":[{"finish_reason":"length"}]}', "data: [DONE]"),
        ("event: error", "data: {}", "data: [DONE]"),
    ],
)
def test_fast_error_never_flushes_unterminated_command(post: Mock, ending: tuple[str, ...]) -> None:
    post.return_value = Reply(lines=(_sse("click 123"), *ending))
    callback = Mock()
    with pytest.raises(RuntimeError):
        _call("fast", callback)
    callback.assert_called_once_with("click 123", "")
    assert post.return_value.closed


@pytest.mark.parametrize("mode", ["fast", "reflect", "rescue"])
def test_cancel_before_network(post: Mock, mode: str) -> None:
    callback = Mock()
    assert _call(mode, callback, should_stop=lambda: True)["finishReason"] == "cancelled"
    post.assert_not_called()
    callback.assert_not_called()


@pytest.mark.parametrize("mode", ["fast", "reflect", "rescue"])
def test_cancel_before_result_arrives(post: Mock, mode: str) -> None:
    stopped = threading.Event()

    def delayed(*_args: Any, **_kwargs: Any) -> Reply:
        stopped.set()
        return Reply(_json("late"))

    post.side_effect = delayed
    callback = Mock()
    result = _call(mode, callback, should_stop=stopped.is_set)
    assert result["finishReason"] == "cancelled" and not result["content"]
    callback.assert_not_called()


def test_fast_abort_drops_partial_stream(post: Mock) -> None:
    stopped = threading.Event()
    post.return_value = Reply(lines=(_sse("click 12"), _sse("3 456"), "data: [DONE]"))
    callback = Mock(side_effect=lambda *_: stopped.set())
    result = _call("fast", callback, should_stop=stopped.is_set)
    assert result["finishReason"] == "cancelled" and not result["content"]
    callback.assert_called_once_with("click 12", "")


def test_empty_reflection_never_retries_or_forwards_reasoning(post: Mock) -> None:
    post.return_value = Reply(_json(""))
    callback = Mock()
    result = _call("reflect", callback)
    assert result["content"] == result["reasoning"] == ""
    callback.assert_not_called()
    post.assert_called_once()


@pytest.mark.parametrize("mode", ["fast", "reflect", "rescue"])
def test_error_and_tool_results_fail_closed(post: Mock, mode: str) -> None:
    callback = Mock()
    for body in ({"error": {"message": "private"}}, {"choices": [{"message": {"tool_calls": [{"id": "tool"}]}}]}):
        post.return_value = Reply(body)
        with pytest.raises(RuntimeError):
            _call(mode, callback)
    callback.assert_not_called()


class Server:
    def __init__(self) -> None:
        self.methods: dict[str, Callable[..., Any]] = {}
        self.events: list[dict[str, Any]] = []
        self.complete = threading.Event()

    def method(self, name: str) -> Callable[..., Any]:
        def add(handler: Callable[..., Any]) -> Callable[..., Any]:
            self.methods[name] = handler
            return handler

        return add

    def notify(self, method: str, event: dict[str, Any]) -> None:
        assert method == "ai.chat.event"
        self.events.append(event)
        if event["kind"] != "delta":
            self.complete.set()


def _register() -> Server:
    server = Server()
    ai.register(server, None)  # type: ignore[arg-type]
    return server


def _params(mode: Any) -> dict[str, Any]:
    return {
        "model": "vision",
        "baseUrl": "https://gateway.example",
        "automationMode": mode,
        "messages": [{"role": "user", "content": "check"}],
    }


def test_rpc_json_only_done(post: Mock) -> None:
    server = _register()
    ack = server.methods["ai.chat"](_params("reflect"))
    assert server.complete.wait(2)
    assert len(server.events) == 1
    done = server.events[0]
    assert done["kind"] == "done" and done["requestId"] == ack["requestId"]
    assert done["content"] == '{"task_completed":true}' and not done["cancelled"]
    assert not done["reasoning"] and not done["toolCalls"]
    assert post.call_args.kwargs["json"]["stream"] is False


def test_rpc_stream_failure_is_error_not_done(post: Mock) -> None:
    post.return_value = Reply(lines=(_sse("click 3"), 'data: {"error":{"message":"private"}}'))
    server = _register()
    server.methods["ai.chat"](_params("fast"))
    assert server.complete.wait(2)
    assert [event["kind"] for event in server.events] == ["delta", "error"]
    assert "private" not in str(server.events)


def test_rpc_prefill_returns_done_without_streaming(post: Mock) -> None:
    post.return_value = Reply(_json(""))
    server = _register()
    ack = server.methods["ai.chat"](_params("prefill"))
    assert server.complete.wait(2)
    assert len(server.events) == 1
    assert server.events[0]["kind"] == "done" and server.events[0]["requestId"] == ack["requestId"]
    assert not server.events[0]["cancelled"]
    assert post.call_args.kwargs["json"]["stream"] is False
    assert post.call_args.kwargs["json"]["max_tokens"] == 1


@pytest.mark.parametrize("invalid", ["FAST", "", "other", 7, [], False])
def test_rpc_rejects_invalid_mode(post: Mock, invalid: Any) -> None:
    server = _register()
    with pytest.raises(ValueError, match="automationMode"):
        server.methods["ai.chat"](_params(invalid))
    post.assert_not_called()


def test_rpc_cancel_suppresses_late_nonstream_result(post: Mock) -> None:
    started = threading.Event()
    release = threading.Event()

    def delayed(*_args: Any, **_kwargs: Any) -> Reply:
        started.set()
        assert release.wait(2)
        return Reply(_json("late"))

    post.side_effect = delayed
    server = _register()
    ack = server.methods["ai.chat"](_params("rescue"))
    assert started.wait(2)
    assert server.methods["ai.chat.cancel"](ack) == {"cancelled": True}
    release.set()
    assert server.complete.wait(2)
    assert len(server.events) == 1
    assert server.events[0]["cancelled"] and not server.events[0]["content"]
