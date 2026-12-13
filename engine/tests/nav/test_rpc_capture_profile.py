"""Profile selection is shared by capture and scan RPC without changing result shapes."""

from types import SimpleNamespace
from typing import Any

import numpy as np
import pytest

from gamepilot.core.image_codec import decode_frame_data_url
from gamepilot.protocol import METHOD_NAV_CAPTURE, METHOD_NAV_SCAN_START
from gamepilot.rpc import nav


class FakeServer:
    def __init__(self) -> None:
        self.methods: dict[str, Any] = {}

    def method(self, name: str) -> Any:
        def register(handler: Any) -> Any:
            self.methods[name] = handler
            return handler

        return register


@pytest.fixture
def rpc(monkeypatch: pytest.MonkeyPatch) -> dict[str, Any]:
    frame = np.random.default_rng(12).integers(0, 32, size=(100, 200, 3), dtype=np.uint8)
    manager = SimpleNamespace(get=lambda _: SimpleNamespace(last_frame=frame))
    server = FakeServer()
    monkeypatch.setattr(nav, "_SCANS", {})
    nav.register(server, manager)  # type: ignore[arg-type]
    return {"methods": server.methods, "frame": frame}


@pytest.mark.parametrize(
    ("selection", "bounds"),
    [
        ({}, (0, 100, 0, 200)),
        ({"profile": "manual"}, (0, 100, 0, 200)),
        ({"profile": "world-map"}, (12, 78, 4, 160)),
        ({"profile": "world-map", "roi": None}, (12, 78, 4, 160)),
        ({"roi": [0.1, 0.2, 0.3, 0.4]}, (20, 60, 20, 80)),
        ({"profile": "world-map", "roi": [0.1, 0.2, 0.3, 0.4]}, (20, 60, 20, 80)),
    ],
)
def test_capture_lossless_png(rpc: dict[str, Any], selection: dict[str, Any], bounds: tuple[int, ...]) -> None:
    result = rpc["methods"][METHOD_NAV_CAPTURE]({"deviceId": "device-1", **selection})
    top, bottom, left, right = bounds
    expected = rpc["frame"][top:bottom, left:right]
    assert set(result) == {"image", "width", "height"}
    assert result["image"].startswith("data:image/png;base64,")
    assert (result["height"], result["width"]) == expected.shape[:2]
    np.testing.assert_array_equal(decode_frame_data_url(result["image"]), expected)


@pytest.mark.parametrize("method", [METHOD_NAV_CAPTURE, METHOD_NAV_SCAN_START])
@pytest.mark.parametrize("profile", ["bogus", None, False, {}])
def test_rpc_rejects_bad_profile(rpc: dict[str, Any], method: str, profile: object) -> None:
    with pytest.raises(ValueError, match="profile"):
        rpc["methods"][method]({"deviceId": "device-1", "profile": profile, "roi": [0, 0, 1, 1]})


@pytest.mark.parametrize(
    ("selection", "expected"),
    [
        ({"profile": "world-map"}, (0.02, 0.12, 0.78, 0.66)),
        ({"roi": [0.1, 0.2, 0.3, 0.4]}, (0.1, 0.2, 0.3, 0.4)),
        ({"profile": "manual", "roi": [0.1, 0.2, 0.3, 0.4]}, (0.1, 0.2, 0.3, 0.4)),
        ({"profile": "world-map", "roi": [0.1, 0.2, 0.3, 0.4]}, (0.1, 0.2, 0.3, 0.4)),
    ],
)
def test_scan_receives_resolved_roi(
    rpc: dict[str, Any], monkeypatch: pytest.MonkeyPatch, selection: dict[str, Any], expected: tuple[float, ...]
) -> None:
    started = []

    class FakeScan:
        def __init__(self, session: Any, roi: tuple[float, ...], *, device_id: str, project_id: str, wait_for_display: bool) -> None:
            self.scan_id = "scan-1"
            self.device_id = device_id
            self.roi = roi
            assert wait_for_display

        def set_match_threshold(self, value: float) -> None:
            assert value == .5

        def set_min_overlap(self, value: float) -> None:
            assert value == .25

        def start(self) -> None:
            started.append(self)

    monkeypatch.setattr(nav.scan, "ScanSession", FakeScan)
    result = rpc["methods"][METHOD_NAV_SCAN_START]({"deviceId": "device-1", **selection})
    assert result == {"scanId": "scan-1"}
    assert started[0].roi == expected
    assert started[0].device_id == "device-1"


@pytest.mark.parametrize("selection", [{}, {"profile": "manual"}])
def test_manual_scan_requires_roi(rpc: dict[str, Any], selection: dict[str, Any]) -> None:
    with pytest.raises(ValueError, match="小地图选区无效"):
        rpc["methods"][METHOD_NAV_SCAN_START]({"deviceId": "device-1", **selection})
