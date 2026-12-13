from __future__ import annotations

import pytest
from test_extensions import Models, package

from gamepilot.core.extensions import Extensions
from gamepilot.core.extensions.perf import PerfService


class Components:
    def __init__(self) -> None:
        self.calls: list[tuple[str, dict]] = []
        self.stopped: list[str] = []
        self.fail: str | None = None
        self.active = False

    def infer(self, component, payload, timeout_ms, cancel_event=None):
        self.calls.append((component, dict(payload)))
        if self.fail:
            raise RuntimeError(self.fail)
        op = payload.get("op")
        if op == "hello":
            return {"version": "1.0.0", "platforms": ["android"], "assets": {"apk": True}}
        if op == "devices.list":
            return {"devices": [{"id": "dev-1", "platform": "android"}]}
        if op == "session.start":
            if self.active:
                raise RuntimeError("已有采集会话在运行，请先停止")
            self.active = True
            return {"jobId": "job-1", "sessionId": "sess-1"}
        if op == "session.stop":
            self.active = False
            return {"jobId": "job-2"}
        if op == "session.poll":
            return {"cursor": payload.get("cursor", 0) + 1, "running": True, "samples": []}
        return {"ok": True}

    def stop(self, component):
        self.stopped.append(component)


class Provider:
    def __init__(self) -> None:
        self.calls: list[tuple[str, str, dict]] = []
        self.shutdowns: list[str | None] = []

    def call(self, ident, component, method, payload, cancel_event=None):
        self.calls.append((ident, method, dict(payload)))
        return {"ok": True}

    def shutdown(self, ident=None):
        self.shutdowns.append(ident)


def test_proxy_attaches_data_dir_to_every_request(tmp_path):
    """dataDir 必须和 op 在同一条请求里：worker 可能在两次请求之间被并发错误重启。"""
    components = Components()
    service = PerfService(components, data_root=tmp_path / "perf")

    assert service.call("perfdeck", "perfdeck-collector", "perf.devices", {})["devices"][0]["id"] == "dev-1"
    ops = [payload["op"] for _component, payload in components.calls]
    assert ops == ["devices.list"]
    assert components.calls[0][1]["dataDir"].endswith("/perfdeck")

    service.call("perfdeck", "perfdeck-collector", "perf.metrics", {"mode": "wifi"})
    ops = [payload["op"] for _component, payload in components.calls]
    assert ops == ["devices.list", "metrics.list"]
    assert components.calls[-1][1]["mode"] == "wifi"
    assert all(payload["dataDir"].endswith("/perfdeck") for _component, payload in components.calls)


def test_proxy_rejects_concurrent_sessions(tmp_path):
    components = Components()
    service = PerfService(components, data_root=tmp_path / "perf")
    payload = {"deviceId": "dev-1", "package": "com.example.game", "mode": "wifi", "metrics": ["fps"]}
    assert service.call("perfdeck", "perfdeck-collector", "perf.start", payload)["sessionId"] == "sess-1"
    with pytest.raises(RuntimeError, match="已有采集会话"):
        service.call("perfdeck", "perfdeck-collector", "perf.start", payload)
    service.call("perfdeck", "perfdeck-collector", "perf.stop", {"sessionId": "sess-1"})
    service.call("perfdeck", "perfdeck-collector", "perf.start", payload)


def test_proxy_rejects_unknown_or_missing_params(tmp_path):
    service = PerfService(Components(), data_root=tmp_path / "perf")
    with pytest.raises(ValueError, match="不支持的参数"):
        service.call("perfdeck", "perfdeck-collector", "perf.devices", {"evil": 1})
    with pytest.raises(ValueError, match="deviceId"):
        service.call("perfdeck", "perfdeck-collector", "perf.apps", {})


def test_proxy_shutdown_stops_component(tmp_path):
    components = Components()
    service = PerfService(components, data_root=tmp_path / "perf")
    service.call("perfdeck", "perfdeck-collector", "perf.devices", {})
    service.shutdown("perfdeck")
    assert components.stopped == ["perfdeck-collector"]


def test_manager_enforces_perf_permissions(tmp_path):
    models = Models()
    manager = Extensions(tmp_path / "installed", models)
    manager.install(package(tmp_path, nested=True, changes={"permissions": ["perf.read", "perf.control"]}))
    provider = Provider()
    manager.configure_perf(provider)
    assert manager.perf("test-tool", "perf.devices", {}) == {"ok": True}
    manager.set_enabled("test-tool", False)
    assert provider.shutdowns == ["test-tool"]
    with pytest.raises(PermissionError, match="disabled"):
        manager.perf("test-tool", "perf.devices", {})


def test_manager_read_only_permission_cannot_start(tmp_path):
    manager = Extensions(tmp_path / "installed", Models())
    manager.install(package(tmp_path, nested=True, changes={"permissions": ["perf.read", "model.infer"]}))
    manager.configure_perf(Provider())
    assert manager.perf("test-tool", "perf.devices", {}) == {"ok": True}
    with pytest.raises(PermissionError, match=r"perf\.control"):
        manager.perf("test-tool", "perf.start", {"deviceId": "d", "package": "p"})


class CountingModels(Models):
    def __init__(self) -> None:
        super().__init__()
        self.install_count = 0

    def install(self, source):
        self.install_count += 1
        super().install(source)


def test_reinstalling_an_owned_component_updates_it(tmp_path):
    models = CountingModels()
    manager = Extensions(tmp_path / "installed", models)
    manager.install(package(tmp_path, nested=True, changes={"permissions": ["perf.control"]}))
    manager.install(package(tmp_path, nested=True, changes={"permissions": ["perf.control"]}))
    assert models.install_count == 2


def test_component_requires_model_infer_or_perf_control(tmp_path):
    manager = Extensions(tmp_path / "installed", Models())
    manager.install(package(tmp_path, nested=True, changes={"permissions": ["perf.control"]}))
    manager2 = Extensions(tmp_path / "installed2", Models())
    with pytest.raises(ValueError, match=r"model\.infer or perf\.control"):
        manager2.install(package(tmp_path, nested=True, changes={"permissions": ["storage"]}))
