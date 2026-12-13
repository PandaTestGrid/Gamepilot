"""Virtual displays use independent identities and the official 5.0.1 wire."""

import hashlib
import runpy
import struct
import sys
from types import SimpleNamespace
from unittest.mock import Mock

import pytest

from gamepilot.devices.android import AndroidController
from gamepilot.devices.android_virtual_display import make_uri, validate_options
from gamepilot.devices.scrcpy import SCRCPY_VERSION, ScrcpyChannel
from gamepilot.rpc.device_factory import device_id_for, parse_device_uri
from gamepilot.rpc.devices import _mark_connected


def test_unique_virtual_uri_not_main_or_hardware_display():
    first = make_uri("00123", 1080, 1920, 320, "com.example.app")
    second = make_uri("00123", 1080, 1920, 320, "com.example.app")
    scheme, options = parse_device_uri(first)
    assert options["serial"] == "00123"
    assert device_id_for(scheme, options) != device_id_for(*parse_device_uri(second))
    assert device_id_for(scheme, options) != "android:00123"
    controller = AndroidController(**options)
    controller._resolve_display()
    assert controller._display_info is None
    assert controller.virtual == options["virtual"]


@pytest.mark.parametrize(
    "field,value", [("width", True), ("height", 0), ("dpi", 1001), ("package", "com.app;reboot"), ("width", 8193)]
)
def test_invalid_create(field, value):
    args = dict(serial="test", width=1080, height=1920, dpi=320, package="com.example.app")
    args[field] = value
    with pytest.raises(ValueError):
        make_uri(**args)


def test_malformed_direct_uri_rejected():
    with pytest.raises(ValueError):
        validate_options("bad", "1080x1920/320", "com.example.app")
    _scheme, options = parse_device_uri(make_uri("s", 100, 100, 100, "com.example.app"))
    with pytest.raises(ValueError):
        AndroidController(**options, display=1)


def test_spawn_virtual_options_not_main_or_start_app_option(monkeypatch):
    process = Mock(stderr=None)
    popen = Mock(return_value=process)
    monkeypatch.setattr("gamepilot.devices.scrcpy.subprocess.Popen", popen)
    channel = ScrcpyChannel("test", "adb", "server", new_display="1080x1920/320", start_app="com.example.app")
    channel._remote_jar = "/data/local/tmp/owned.jar"
    channel._spawn_server()
    args = popen.call_args.args[0]
    assert "5.0.1" in args
    assert "new_display=1080x1920/320" in args
    assert "vd_destroy_content=true" in args
    assert not any(arg.startswith(("display_id=", "start_app=")) for arg in args)


def test_handshake_and_start_app_wire_no_global_cleanup(monkeypatch):
    channel = ScrcpyChannel("test", "adb", "server", new_display="100x200/320", start_app="com.example.app")
    video, control = Mock(), Mock()
    monkeypatch.setattr("gamepilot.devices.scrcpy._connect", Mock(side_effect=[video, control]))
    monkeypatch.setattr(
        "gamepilot.devices.scrcpy._read_exactly",
        Mock(
            side_effect=[
                b"\0",
                b"name".ljust(64, b"\0"),
                struct.pack(">I", 0x68323634),
                struct.pack(">III", 0x80000000, 100, 200),
            ]
        ),
    )
    cleanup = Mock(side_effect=AssertionError("unrelated cleanup"))
    monkeypatch.setattr("gamepilot.devices.scrcpy.ensure_device_clean", cleanup)
    monkeypatch.setitem(sys.modules, "av", SimpleNamespace(CodecContext=Mock()))
    monkeypatch.setattr("gamepilot.devices.scrcpy.threading.Thread", Mock())
    channel._push_server = Mock()
    channel._spawn_server = Mock()
    channel._adb = Mock()
    channel.start()
    control.sendall.assert_called_once_with(b"\x10\x0fcom.example.app")
    assert channel.video_size == (100, 200)
    assert SCRCPY_VERSION == "5.0.1"
    cleanup.assert_not_called()


def test_virtual_survives_scan_without_replacing_main():
    controller = Mock(virtual="uuid")
    controller.to_dict.return_value = {"name": "virtual"}
    session = SimpleNamespace(started=True, controller=controller, source_uri="Android:///?virtual=uuid")
    server = SimpleNamespace(sessions=SimpleNamespace(sessions={"android:s:virtual:uuid": session}))
    result = _mark_connected(server, {"devices": [{"id": "android:s", "status": "discovered"}]})
    assert [row["id"] for row in result["devices"]] == ["android:s", "android:s:virtual:uuid"]
    assert result["devices"][0]["status"] == "discovered"
    assert result["devices"][1]["status"] == "connected"


def test_vendor_matches_official_checksum():
    from pathlib import Path

    root = Path(__file__).resolve().parents[2]
    packaging = runpy.run_path(str(root / "packaging/fetch_release_assets.py"))
    assert hashlib.sha256((root / "vendor/scrcpy-server").read_bytes()).hexdigest() == packaging["SCRCPY_SERVER_SHA256"]
