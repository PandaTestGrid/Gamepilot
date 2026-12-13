"""Depth inference registration must not expose removed trial input adapters."""
from __future__ import annotations

from typing import Any

import pytest

from gamepilot.rpc import depth


@pytest.mark.parametrize("manager", [None, object()])
def test_depth_register_exposes_only_inference_methods(manager: Any) -> None:
    handlers: dict[str, Any] = {}

    class Server:
        def method(self, name: str) -> Any:
            def register(handler: Any) -> Any:
                handlers[name] = handler
                return handler

            return register

    depth.register(Server(), manager)

    assert set(handlers) == {"depth.status", "depth.model.add", "depth.estimate", "depth.release"}
