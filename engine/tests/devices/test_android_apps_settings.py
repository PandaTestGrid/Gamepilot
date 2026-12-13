"""Mock actual scrcpy 5.0.1 LogUtils output and adb settings argv only."""

import subprocess
from types import SimpleNamespace
from unittest.mock import Mock

import pytest

from gamepilot.devices.android_apps import list_apps, parse_apps
from gamepilot.devices.android_show_touches import get_show_touches, set_show_touches


def row(name, package, system=False):
    units = len(name.encode("utf-16-le")) // 2
    padding = " " * (30 - units) if units < 30 else "\n" + " " * 33
    return f" {'*' if system else '-'} {name}{padding} {package}\n"


OUTPUT = (
    "[server] INFO: Device: [Test] Test (Android 15)\n"
    "[server] INFO: Processing Android apps... (this may take some time)\n"
    "[server] INFO: List of apps:\n"
    + row("设置", "com.android.settings", True)
    + row("微信 分身", "com.tencent.mm")
    + row("An app with spaces", "com.example.spaces")
    + row("这是一个非常长的中文应用程序名称" * 3, "com.example.long")
    + row("😀" * 15, "com.example.emoji")
    + row("Platform", "android", True)
)


@pytest.fixture
def controller():
    return SimpleNamespace(serial="serial:5555", _scrcpy=SimpleNamespace(
        adb_path="C:/actual adb/adb.exe", _remote_jar="/data/local/tmp/gamepilot-scrcpy-0123abcd.jar"
    ))


def completed(stdout=b"", stderr=b"", returncode=0):
    return subprocess.CompletedProcess([], returncode, stdout, stderr)


def test_actual_output_localized_and_wrapped_labels():
    apps = parse_apps(OUTPUT)
    assert apps[:3] == [
        {"name": "设置", "packageName": "com.android.settings"},
        {"name": "微信 分身", "packageName": "com.tencent.mm"},
        {"name": "An app with spaces", "packageName": "com.example.spaces"},
    ]
    assert apps[3]["name"] == "这是一个非常长的中文应用程序名称" * 3
    assert apps[4]["name"] == "😀" * 15
    assert apps[5]["packageName"] == "android"
    assert parse_apps("[server] INFO: List of apps:\n") == []


@pytest.mark.parametrize("output", [
    "", "[server] ERROR: failure", "List of apps:\n - malformed",
    "List of apps:\n" + row("x" * 30, "com.app")[:-8],
    "List of apps:\n - short\n                                  com.app\n",
    "List of apps:\n - Name                         com.app;reboot\n",
    "List of apps:\n" + row("Name", "com.app") * 2,
])
def test_no_fake_empty_success(output):
    with pytest.raises(RuntimeError):
        parse_apps(output)


def test_long_label_ending_in_package_like_word_is_not_mistaken_for_inline():
    name = "x" * 29 + "  com.fake"
    assert parse_apps("List of apps:\n" + row(name, "com.real")) == [
        {"name": name, "packageName": "com.real"}
    ]


def test_enumerate_uses_live_channel_no_mirroring_or_push(controller, monkeypatch):
    capture = Mock(return_value=completed(OUTPUT.encode()))
    monkeypatch.setattr("gamepilot.devices.android_apps.run_capture", capture)
    assert list_apps(controller)[0]["name"] == "设置"
    capture.assert_called_once_with([
        "C:/actual adb/adb.exe", "-s", "serial:5555", "shell",
        "CLASSPATH=/data/local/tmp/gamepilot-scrcpy-0123abcd.jar", "app_process", "/",
        "com.genymobile.scrcpy.Server", "5.0.1", "list_apps=true", "cleanup=false", "log_level=info",
    ], timeout=30, text=False)


@pytest.mark.parametrize("result", [completed(stderr=b"bad version", returncode=1), completed(b"not a list")])
def test_enumerate_errors_propagate(controller, monkeypatch, result):
    monkeypatch.setattr("gamepilot.devices.android_apps.run_capture", Mock(return_value=result))
    with pytest.raises(RuntimeError):
        list_apps(controller)


def test_enumerate_timeout_propagates(controller, monkeypatch):
    monkeypatch.setattr("gamepilot.devices.android_apps.run_capture", Mock(side_effect=subprocess.TimeoutExpired("adb", 30)))
    with pytest.raises(subprocess.TimeoutExpired):
        list_apps(controller)


def test_reject_untrusted_remote_shell_path(controller, monkeypatch):
    capture = Mock()
    monkeypatch.setattr("gamepilot.devices.android_apps.run_capture", capture)
    controller._scrcpy._remote_jar = "/tmp/server;reboot"
    with pytest.raises(RuntimeError):
        list_apps(controller)
    capture.assert_not_called()


@pytest.mark.parametrize("value,expected", [(b"0\n", False), (b"1\r\n", True), (b"null\n", False)])
def test_get_setting(controller, monkeypatch, value, expected):
    capture = Mock(return_value=completed(value))
    monkeypatch.setattr("gamepilot.devices.android_show_touches.run_capture", capture)
    assert get_show_touches(controller) is expected
    capture.assert_called_once_with([
        "C:/actual adb/adb.exe", "-s", "serial:5555", "shell", "settings", "--user", "current", "get", "system", "show_touches",
    ], timeout=10, text=False)


@pytest.mark.parametrize("enabled", [True, False])
def test_put_and_verify_setting(controller, monkeypatch, enabled):
    capture = Mock(side_effect=[completed(), completed(b"1" if enabled else b"0")])
    monkeypatch.setattr("gamepilot.devices.android_show_touches.run_capture", capture)
    assert set_show_touches(controller, enabled) is enabled
    assert [call.args[0] for call in capture.call_args_list] == [
        ["C:/actual adb/adb.exe", "-s", "serial:5555", "shell", "settings", "--user", "current",
         "put", "system", "show_touches", "1" if enabled else "0"],
        ["C:/actual adb/adb.exe", "-s", "serial:5555", "shell", "settings", "--user", "current",
         "get", "system", "show_touches"],
    ]


def test_enable_initially_absent_setting(controller, monkeypatch):
    capture = Mock(side_effect=[completed(b"null\n"), completed(), completed(b"1\n")])
    monkeypatch.setattr("gamepilot.devices.android_show_touches.run_capture", capture)
    assert get_show_touches(controller) is False
    assert set_show_touches(controller, True) is True
    assert [call.args[0][7] for call in capture.call_args_list] == ["get", "put", "get"]


@pytest.mark.parametrize("value", [None, 0, 1, "true", [], {}])
def test_set_requires_exact_boolean(controller, monkeypatch, value):
    capture = Mock()
    monkeypatch.setattr("gamepilot.devices.android_show_touches.run_capture", capture)
    with pytest.raises(ValueError):
        set_show_touches(controller, value)
    capture.assert_not_called()


@pytest.mark.parametrize("result", [
    completed(b""), completed(b"2"), completed(b"true"), completed(b"NULL"),
    completed(b"0\n1"), completed(stderr=b"Permission denied"), completed(returncode=1),
    completed(b"null", stderr=b"Permission denied"), completed(b"null", returncode=1),
])
def test_invalid_setting_or_command_error(controller, monkeypatch, result):
    monkeypatch.setattr("gamepilot.devices.android_show_touches.run_capture", Mock(return_value=result))
    with pytest.raises(RuntimeError):
        get_show_touches(controller)


@pytest.mark.parametrize("results", [
    [completed(b"Error: rejected")], [completed(), completed(b"0")],
])
def test_put_cannot_report_false_success(controller, monkeypatch, results):
    monkeypatch.setattr("gamepilot.devices.android_show_touches.run_capture", Mock(side_effect=results))
    with pytest.raises(RuntimeError):
        set_show_touches(controller, True)
