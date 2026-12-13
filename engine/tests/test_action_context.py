"""Context rejection retries drop history pairs, never the current screen/rules."""
from copy import deepcopy
from typing import Any

import pytest

from gamepilot.core import action_model


class Response:
    def __init__(self, status: int, text: str = "") -> None:
        self.status_code = status
        self.text = text

    def json(self) -> dict[str, Any]:
        return {"choices": [{"message": {"content": "action"}}]}


@pytest.mark.parametrize("mode", ["llamacpp", "vllm"])
def test_context_retry_preserves_current_turn_and_rules(monkeypatch: pytest.MonkeyPatch, mode: str) -> None:
    messages = action_model.build_messages(
        system="rules", history=[{"image": "old1", "action": "a"}, {"image": "old2", "action": "b"}],
        image="current", mode=mode,
    )
    original = deepcopy(messages)
    calls: list[dict[str, Any]] = []

    def post(*_args: Any, **kwargs: Any) -> Response:
        calls.append(deepcopy(kwargs["json"]))
        return Response(400, '{"error":{"type":"exceed_context_size_error"}}') if len(calls) < 3 else Response(200)

    monkeypatch.setattr(action_model.requests, "post", post)
    assert action_model.predict(base_url="http://x/v1", api_key="", model="m", messages=messages, mode=mode) == "action"
    assert [len(call["messages"]) for call in calls] == [len(messages), len(messages)-2, len(messages)-4]
    assert calls[-1]["messages"] == action_model.build_messages(system="rules", history=[], image="current", mode=mode)
    assert messages == original


def test_no_history_context_error_is_bounded_and_actionable(monkeypatch: pytest.MonkeyPatch) -> None:
    calls = []

    def post(*_args: Any, **kwargs: Any) -> Response:
        calls.append(kwargs)
        return Response(400, 'request exceeds the available context size')

    monkeypatch.setattr(action_model.requests, "post", post)
    with pytest.raises(RuntimeError, match="降低画质"):
        action_model.predict(base_url="http://x/v1", api_key="", model="m", messages=action_model.build_messages(
            system="rules", history=[], image="current", mode="vllm"), mode="vllm")
    assert len(calls) == 1
