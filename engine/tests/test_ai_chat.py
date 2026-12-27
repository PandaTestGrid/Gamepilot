"""OpenAI 兼容 AI 会话：URL 拼接 + SSE 流式解析。"""

from __future__ import annotations

from typing import Any

import pytest

from gamepilot.core import ai_chat


class FakeResponse:
    def __init__(self, lines: list[str], content_type: str = 'text/event-stream') -> None:
        self.status_code = 200
        self.reason = 'OK'
        self.headers = {'Content-Type': content_type}
        self._lines = lines
        self.text = ''

    def __enter__(self) -> FakeResponse:
        return self

    def __exit__(self, *_args: Any) -> None:
        return None

    def iter_lines(self, decode_unicode: bool = False) -> Any:
        _ = decode_unicode
        yield from self._lines


def test_chat_url_accepts_base_or_full_endpoint() -> None:
    assert ai_chat.chat_url('https://api.openai.com/v1') == 'https://api.openai.com/v1/chat/completions'
    assert (
        ai_chat.chat_url('https://api.openai.com/v1/chat/completions')
        == 'https://api.openai.com/v1/chat/completions'
    )
    assert ai_chat.models_url('https://api.openai.com/v1') == 'https://api.openai.com/v1/models'


def test_stream_chat_parses_content_and_reasoning(monkeypatch: pytest.MonkeyPatch) -> None:
    lines = [
        'data: {"choices":[{"delta":{"reasoning_content":"先想一下"}}]}',
        '',
        'data: {"choices":[{"delta":{"content":"你好"}}]}',
        'data: {"choices":[{"delta":{"content":"，世界"},"finish_reason":"stop"}]}',
        'data: [DONE]',
    ]
    monkeypatch.setattr(ai_chat.requests, 'post', lambda *_args, **_kwargs: FakeResponse(lines))
    deltas: list[tuple[str, str]] = []

    result = ai_chat.stream_chat(
        base_url='https://api.example.com/v1',
        api_key='sk-test',
        model='any-model',
        messages=[{'role': 'user', 'content': 'hi'}],
        on_delta=lambda content, reasoning: deltas.append((content, reasoning)),
    )

    assert result['content'] == '你好，世界'
    assert result['reasoning'] == '先想一下'
    assert deltas == [('', '先想一下'), ('你好', ''), ('，世界', '')]
    assert result['finishReason'] == 'stop'


def test_stream_chat_falls_back_to_plain_json(monkeypatch: pytest.MonkeyPatch) -> None:
    class JsonResponse(FakeResponse):
        def json(self) -> dict[str, Any]:
            return {
                'choices': [{'message': {'content': '整段回复'}, 'finish_reason': 'stop'}],
                'usage': {'total_tokens': 3},
            }

    monkeypatch.setattr(
        ai_chat.requests,
        'post',
        lambda *_args, **_kwargs: JsonResponse([], content_type='application/json'),
    )
    deltas: list[str] = []
    result = ai_chat.stream_chat(
        base_url='http://localhost:11434/v1',
        api_key='',
        model='',
        messages=[{'role': 'user', 'content': 'hi'}],
        on_delta=lambda content, _reasoning: deltas.append(content),
    )
    assert result['content'] == '整段回复'
    assert deltas == ['整段回复']


def test_stream_chat_reports_http_error(monkeypatch: pytest.MonkeyPatch) -> None:
    class ErrorResponse(FakeResponse):
        def __init__(self) -> None:
            super().__init__([])
            self.status_code = 401
            self.reason = 'Unauthorized'
            self.text = '{"error":"bad key"}'

    monkeypatch.setattr(ai_chat.requests, 'post', lambda *_args, **_kwargs: ErrorResponse())
    with pytest.raises(RuntimeError) as raised:
        ai_chat.stream_chat(
            base_url='https://api.example.com/v1',
            api_key='bad',
            model='x',
            messages=[{'role': 'user', 'content': 'hi'}],
            on_delta=lambda *_args: None,
        )
    assert '401' in str(raised.value)


def test_chat_jobs_cancel_all_marks_every_request() -> None:
    jobs = ai_chat.ChatJobs()
    first = jobs.begin('r1')
    second = jobs.begin('r2')

    assert jobs.cancel_all() == 2
    assert first.is_set()
    assert second.is_set()
    jobs.finish('r1')
    jobs.finish('r2')
    assert jobs.cancel_all() == 0


def test_stream_chat_turns_off_thinking_on_official_deepseek(monkeypatch: pytest.MonkeyPatch) -> None:
    captured: dict[str, Any] = {}

    def fake_post(url: str, **kwargs: Any) -> FakeResponse:
        captured['url'] = url
        captured.update(kwargs)
        return FakeResponse(['data: [DONE]'])

    monkeypatch.setattr(ai_chat.requests, 'post', fake_post)
    ai_chat.stream_chat(
        base_url='https://api.deepseek.com/v1',
        api_key='sk-test',
        model='deepseek-v4-flash',
        messages=[{'role': 'user', 'content': 'hi'}],
        on_delta=lambda *_args: None,
        reasoning_effort='off',
    )

    payload = captured['json']
    assert payload['thinking'] == {'type': 'disabled'}
    assert 'reasoning_effort' not in payload


def test_stream_chat_turns_off_thinking_on_openai_gateway(monkeypatch: pytest.MonkeyPatch) -> None:
    captured: dict[str, Any] = {}

    def fake_post(_url: str, **kwargs: Any) -> FakeResponse:
        captured.update(kwargs)
        return FakeResponse(['data: [DONE]'])

    monkeypatch.setattr(ai_chat.requests, 'post', fake_post)
    ai_chat.stream_chat(
        base_url='https://tokenapi.example.com',
        api_key='sk-test',
        model='deepseek/deepseek-v4-flash',
        messages=[{'role': 'user', 'content': 'hi'}],
        on_delta=lambda *_args: None,
        reasoning_effort='off',
    )

    payload = captured['json']
    assert payload['reasoning_effort'] == 'none'
    assert 'thinking' not in payload


def test_stream_chat_passes_reasoning_effort_only_when_set(monkeypatch: pytest.MonkeyPatch) -> None:
    payloads: list[dict[str, Any]] = []

    def fake_post(_url: str, **kwargs: Any) -> FakeResponse:
        payloads.append(kwargs['json'])
        return FakeResponse(['data: [DONE]'])

    monkeypatch.setattr(ai_chat.requests, 'post', fake_post)
    for effort in (None, 'auto', 'high', 'off'):
        ai_chat.stream_chat(
            base_url='https://api.openai.com/v1',
            api_key='sk-test',
            model='gpt-5',
            messages=[{'role': 'user', 'content': 'hi'}],
            on_delta=lambda *_args: None,
            reasoning_effort=effort,
        )

    assert 'reasoning_effort' not in payloads[0]
    assert 'reasoning_effort' not in payloads[1]
    assert payloads[2]['reasoning_effort'] == 'high'
    assert 'thinking' not in payloads[2]
    assert payloads[3]['reasoning_effort'] == 'none'
    assert 'thinking' not in payloads[3]
