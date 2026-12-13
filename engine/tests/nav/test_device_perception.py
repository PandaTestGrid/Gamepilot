"""Device heading profiles are independent of maps, with the same bounded CAS store."""
from types import SimpleNamespace

import numpy as np
import pytest

from gamepilot.nav import perception_store, store
from gamepilot.rpc import nav_perception


class Server:
    def __init__(self):
        self.methods = {}

    def method(self, name):
        def register(handler):
            self.methods[name] = handler
            return handler
        return register


@pytest.fixture
def methods(monkeypatch, tmp_path):
    monkeypatch.setenv("GAMEPILOT_CONFIG_DIR", str(tmp_path))
    server = Server()
    nav_perception.register(server, SimpleNamespace(get=lambda _: SimpleNamespace(last_frame=np.zeros((20, 30, 3), np.uint8))))
    return server.methods


def test_device_profile_save_reload_observe_without_any_map(methods):
    context = {"deviceId": "android:5555/device"}
    profile = methods["nav.perception.load"](context)["profile"]
    assert profile["mapId"] is None and profile["deviceId"] == context["deviceId"]
    profile["roi"] = [0, 0, 1, 1]
    saved = methods["nav.perception.save"]({**context, "profile": profile, "expectedRevision": 0})["profile"]
    assert methods["nav.perception.load"](context)["profile"] == saved
    result = methods["nav.perception.observe"](context)
    assert result["mapId"] is None and result["deviceId"] == context["deviceId"]
    assert result["profileRevision"] == 1 and result["status"] == "unconfigured"
    assert not store.maps_root().exists()
    with pytest.raises(ValueError, match="conflict"):
        methods["nav.perception.save"]({**context, "profile": profile, "expectedRevision": 0})


def test_device_profiles_are_isolated_and_validate_identity(methods):
    profile = methods["nav.perception.load"]({"deviceId": "one"})["profile"]
    with pytest.raises(ValueError, match="deviceId"):
        methods["nav.perception.save"]({"deviceId": "two", "profile": profile, "expectedRevision": 0})
    assert methods["nav.perception.load"]({"deviceId": "two"})["profile"]["revision"] == 0
    with pytest.raises(ValueError):
        perception_store.load_profile(None, device_id=" " * 5)
    # Path-shaped device ids are hashed, never interpreted as paths or fake maps.
    assert perception_store.load_profile(None, device_id="../../escape")["deviceId"] == "../../escape"
    assert not store.maps_root().exists()
