"""Mapping RPC contract and registration without physical devices."""
from types import SimpleNamespace
from unittest.mock import Mock

import pytest

from gamepilot.rpc.mapping import register

OWNER = "manual:12345678-1234-1234-1234-123456789abc"


def handlers():
    registered = {}
    def method(name):
        def add(handler):
            registered[name] = handler
            return handler
        return add
    mapping = Mock()
    manager = SimpleNamespace(get=Mock(return_value=SimpleNamespace(mapping=mapping)))
    register(SimpleNamespace(method=method), manager)
    return registered, manager, mapping


def test_contract():
    methods, manager, mapping = handlers()
    base = {"deviceId": "device", "owner": OWNER}
    profile = {"joystick": {"centerX": .2, "centerY": .7, "radius": .1}}
    assert methods["mapping.action"]({**base, "profile": profile, "key": "w", "phase": "down"}) == {"ok": True}
    mapping.action.assert_called_once_with(OWNER, profile, "w", "down")
    assert methods["mapping.heartbeat"](base) == {"ok": True}
    mapping.heartbeat.assert_called_once_with(OWNER)
    assert methods["mapping.release"](base) == {"ok": True}
    mapping.release.assert_called_once_with(OWNER)
    manager.get.assert_called_with("device")


@pytest.mark.parametrize("method,params", [
    ("mapping.release", {"deviceId": "device"}),
    ("mapping.release", {"deviceId": "device", "owner": "x"}),
    ("mapping.heartbeat", {"deviceId": " device", "owner": OWNER}),
    ("mapping.action", {"deviceId": "device", "owner": OWNER, "key": "w", "phase": "down"}),
    ("mapping.release", {"deviceId": "device", "owner": OWNER, "unexpected": True}),
])
def test_invalid_contract_no_lookup(method, params):
    methods, manager, _ = handlers()
    with pytest.raises(ValueError):
        methods[method](params)
    manager.get.assert_not_called()
