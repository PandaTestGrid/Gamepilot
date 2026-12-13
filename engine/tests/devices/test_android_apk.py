"""APK installer tests never execute adb or install an application."""

import subprocess
from types import SimpleNamespace
from unittest.mock import Mock

import pytest

from gamepilot.devices.android_apk import INSTALL_TIMEOUT_SECONDS, install_apk, validate_apk_path


@pytest.fixture
def target(tmp_path, monkeypatch):
    apk = tmp_path / "app with spaces & payload.apk"
    apk.write_bytes(b"test APK")
    controller = SimpleNamespace(
        scheme="Android",
        channel="scrcpy",
        serial="serial;echo injected",
        _connected=True,
        _scrcpy=SimpleNamespace(alive=True, adb_path="C:/adb with spaces/adb.exe"),
    )
    run = Mock(return_value=subprocess.CompletedProcess([], 0, "Performing Streamed Install\nSuccess\n", ""))
    monkeypatch.setattr("gamepilot.devices.android_apk.subprocess.run", run)
    return controller, apk, run


def test_argv_no_shell_no_launch_no_downgrade(target):
    controller, apk, run = target
    install_apk(controller, str(apk))
    run.assert_called_once_with(
        [controller._scrcpy.adb_path, "-s", controller.serial, "install", "-r", str(apk.resolve())],
        shell=False,
        capture_output=True,
        text=True,
        encoding="utf-8",
        errors="replace",
        timeout=INSTALL_TIMEOUT_SECONDS,
        check=False,
        creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0),
    )


def test_relative_path_resolves_to_absolute(target, monkeypatch):
    controller, apk, run = target
    monkeypatch.chdir(apk.parent)
    install_apk(controller, apk.name)
    assert run.call_args.args[0][-1] == str(apk.resolve())


@pytest.mark.parametrize("value", [None, 1, [], "", " ", "bad\0.apk", "https://example.org/app.apk", "missing.apk"])
def test_invalid_paths_do_not_execute(target, value):
    controller, _, run = target
    with pytest.raises(ValueError):
        install_apk(controller, value)
    run.assert_not_called()


@pytest.mark.parametrize("suffix", [".apks", ".xapk", ".apkm", ".zip", ".apk.exe"])
def test_split_and_non_apk_rejected(target, suffix):
    controller, apk, run = target
    other = apk.with_suffix(suffix)
    other.write_bytes(b"bundle")
    with pytest.raises(ValueError, match=r"单个 \.apk"):
        install_apk(controller, str(other))
    run.assert_not_called()


def test_directory_not_regular_file(target):
    controller, apk, run = target
    folder = apk.parent / "folder.apk"
    folder.mkdir()
    with pytest.raises(ValueError, match="普通文件"):
        install_apk(controller, str(folder))
    run.assert_not_called()


def test_uppercase_suffix_supported(target):
    _, apk, _ = target
    upper = apk.with_suffix(".APK")
    upper.write_bytes(b"test")
    assert validate_apk_path(str(upper)) == upper.resolve()


@pytest.mark.parametrize(
    "scheme,channel", [("ios", "scrcpy"), ("windows", "scrcpy"), ("synthetic", "scrcpy"), ("Android", "adb")]
)
def test_wrong_platform_or_channel(target, scheme, channel):
    controller, apk, run = target
    controller.scheme, controller.channel = scheme, channel
    with pytest.raises(RuntimeError, match="Android scrcpy"):
        install_apk(controller, str(apk))
    run.assert_not_called()


@pytest.mark.parametrize("state", ["disconnected", "no_channel", "dead", "no_serial", "no_adb"])
def test_missing_live_transport_or_identity(target, state):
    controller, apk, run = target
    if state == "disconnected":
        controller._connected = False
    elif state == "no_channel":
        controller._scrcpy = None
    elif state == "dead":
        controller._scrcpy.alive = False
    elif state == "no_serial":
        controller.serial = ""
    else:
        controller._scrcpy.adb_path = ""
    with pytest.raises(RuntimeError):
        install_apk(controller, str(apk))
    run.assert_not_called()


@pytest.mark.parametrize(
    "code,stdout,stderr",
    [
        (1, "Success", "failure"),
        (0, "", ""),
        (0, "not Success", ""),
        (0, "Failure [INSTALL_FAILED_VERSION_DOWNGRADE]", ""),
        (0, "Success", "Failure [INSTALL_FAILED_TEST_ONLY]"),
    ],
)
def test_failure_and_missing_success(target, code, stdout, stderr):
    controller, apk, run = target
    run.return_value = subprocess.CompletedProcess([], code, stdout, stderr)
    with pytest.raises(RuntimeError, match="APK 安装失败") as error:
        install_apk(controller, str(apk))
    if "INSTALL_FAILED" in stdout + stderr:
        assert "INSTALL_FAILED" in str(error.value)
    assert run.call_count == 1  # no retry with downgrade/test flags


def test_timeout_gracefully_decodes_partial_output(target):
    controller, apk, run = target
    run.side_effect = subprocess.TimeoutExpired("adb", INSTALL_TIMEOUT_SECONDS, output=b"partial", stderr=b"offline")
    with pytest.raises(RuntimeError, match=r"安装超时.*partial"):
        install_apk(controller, str(apk))
    assert run.call_count == 1


def test_adb_launch_failure(target):
    controller, apk, run = target
    run.side_effect = FileNotFoundError("adb missing")
    with pytest.raises(RuntimeError, match="无法运行 adb"):
        install_apk(controller, str(apk))
