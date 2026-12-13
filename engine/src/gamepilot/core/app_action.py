"""Application action contract; platform implementations live behind Controller ports."""

from __future__ import annotations

import re
import threading
from typing import TYPE_CHECKING

from .action_exec import ActionCancelledError

if TYPE_CHECKING:
    from .ports import Controller

APP_OPERATIONS = ("launch", "stop", "restart")
APP_OPERATION_LABELS = {"launch": "启动", "stop": "停止", "restart": "重启"}
# Union of Android package / Apple CFBundleIdentifier syntax; platform ports
# validate their narrower contract again. No whitespace, shell metacharacters,
# scrcpy prefixes (+/?), wildcards, components (/), or implicit coercion.
_IDENTIFIER = re.compile(r"[A-Za-z0-9_-]+(?:\.[A-Za-z0-9_-]+)+")


def validate_app_action(operation: object, identifier: object) -> tuple[str, str]:
    if not isinstance(operation, str) or operation not in APP_OPERATIONS:
        raise ValueError("app.operation 必须是 launch / stop / restart")
    if (
        not isinstance(identifier, str)
        or not _IDENTIFIER.fullmatch(identifier)
        or len(identifier.encode("utf-8")) > 255
    ):
        raise ValueError("app.identifier 必须是有效的应用包名 / Bundle ID（最多 255 字节）")
    return operation, identifier


def perform_app_action(
    controller: Controller,
    operation: str,
    identifier: str,
    *,
    cancel_event: threading.Event | None = None,
) -> None:
    operation, identifier = validate_app_action(operation, identifier)

    def check_cancelled() -> None:
        if cancel_event is not None and cancel_event.is_set():
            raise ActionCancelledError("设备动作已取消")

    check_cancelled()
    if operation in ("stop", "restart"):
        controller.stop_app(identifier)
        check_cancelled()
    if operation in ("launch", "restart"):
        controller.launch_app(identifier)
        check_cancelled()
