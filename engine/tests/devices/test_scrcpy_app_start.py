"""START_APP uses the existing official controller's length-byte wire format."""

from unittest.mock import Mock

import pytest

from gamepilot.devices.scrcpy import MSG_START_APP, ScrcpyChannel


def channel():
    result = ScrcpyChannel("serial", "adb", "server", display_id=7)
    result._control = Mock()
    return result


@pytest.mark.parametrize("package", ["com.example.app", "a." + "b" * 253])
def test_start_application_exact_packet(package):
    current = channel()
    current.start_application(package)
    raw = package.encode("utf-8")
    assert MSG_START_APP == 16
    current._control.sendall.assert_called_once_with(bytes((16, len(raw))) + raw)
    assert current.display_id == 7


@pytest.mark.parametrize("package", [None, True, 1, "", "android", "com.a;reboot", " com.a", "com.a ",
                                     "?com.a", "+com.a", "com.应用", "a." + "b" * 254])
def test_invalid_package_sends_nothing(package):
    current = channel()
    with pytest.raises(ValueError, match="packageName"):
        current.start_application(package)
    current._control.sendall.assert_not_called()


def test_missing_closed_and_failed_control_rejected():
    current = channel()
    current._control = None
    with pytest.raises(RuntimeError, match="未就绪"):
        current.start_application("com.example.app")
    current._control = Mock()
    current._control_closed = True
    with pytest.raises(RuntimeError, match="未就绪"):
        current.start_application("com.example.app")
    current._control_closed = False
    current._control.sendall.side_effect = OSError("broken")
    with pytest.raises(OSError, match="broken"):
        current.start_application("com.example.app")
    with pytest.raises(ConnectionError):
        current.start_application("com.example.app")
    assert current._control.sendall.call_count == 1
