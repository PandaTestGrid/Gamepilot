"""App lifecycle on the current Android connection, without data deletion."""

from __future__ import annotations

from typing import TYPE_CHECKING, Any

from .android_virtual_display import package_name
from .proc import run_capture

if TYPE_CHECKING:
    from .android import AndroidController


def _channel(controller: AndroidController) -> Any:
    if not controller._connected or not controller.serial:
        raise RuntimeError("Android 设备未连接")
    channel = controller._require_control()
    if not channel.alive:
        raise RuntimeError("scrcpy 控制通道未就绪")
    return channel


def launch_app(controller: AndroidController, identifier: str) -> None:
    package = package_name(identifier)
    channel = _channel(controller)
    # The live scrcpy server owns the display. Never reconnect, guess a display,
    # add the force-stop prefix, or fall back to adb am start/monkey.
    try:
        channel.start_application(package)
    except (ConnectionError, OSError) as exc:
        controller._lose_control(exc)


def stop_app(controller: AndroidController, identifier: str) -> None:
    package = package_name(identifier)
    channel = _channel(controller)
    # adb shell rejoins its remote arguments: strict package validation is
    # necessary even with a local argv list. Do not accept arbitrary shell text.
    result = run_capture(
        [channel.adb_path, "-s", controller.serial, "shell", "am", "force-stop", package],
        timeout=15,
    )
    if result.returncode or result.stdout.strip() or result.stderr.strip():
        raise RuntimeError(result.stderr.strip() or result.stdout.strip() or "Android 停止应用失败")
