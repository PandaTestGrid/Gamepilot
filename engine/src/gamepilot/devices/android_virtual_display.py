"""Validated virtual-display identity/options; no global display cleanup."""

from __future__ import annotations

import re
from typing import Any
from urllib.parse import urlencode
from uuid import UUID, uuid4

_PACKAGE = re.compile(r"[A-Za-z_][A-Za-z0-9_]*(?:\.[A-Za-z_][A-Za-z0-9_]*)+")
_DISPLAY = re.compile(r"([0-9]+)x([0-9]+)/([0-9]+)")


def package_name(value: Any) -> str:
    if not isinstance(value, str) or not _PACKAGE.fullmatch(value) or len(value.encode()) > 255:
        raise ValueError("packageName 必须是有效的 Android 包名（最多 255 字节）")
    return value


def dimension(value: Any, name: str, maximum: int = 8192) -> int:
    if type(value) is not int or not 1 <= value <= maximum:
        raise ValueError(f"{name} 必须是 1..{maximum} 的整数")
    return value


def validate_options(virtual: str, new_display: str, start_app: str) -> None:
    try:
        if str(UUID(virtual)) != virtual:
            raise ValueError
    except (ValueError, AttributeError, TypeError) as exc:
        raise ValueError("virtual 必须是规范 UUID") from exc
    match = _DISPLAY.fullmatch(new_display) if isinstance(new_display, str) else None
    if match is None:
        raise ValueError("new_display 必须是 WIDTHxHEIGHT/DPI")
    for name, value, limit in zip(("width", "height", "dpi"), match.groups(), (8192, 8192, 1000), strict=True):
        dimension(int(value), name, limit)
    package_name(start_app)


def make_uri(serial: str, width: Any, height: Any, dpi: Any, package: Any) -> str:
    width = dimension(width, "width")
    height = dimension(height, "height")
    dpi = dimension(dpi, "dpi", 1000)
    package = package_name(package)
    return "Android:///?" + urlencode(
        {
            "serial": serial,
            "virtual": str(uuid4()),
            "new_display": f"{width}x{height}/{dpi}",
            "start_app": package,
        }
    )


def list_apps(controller: Any) -> list[dict[str, str]]:
    """Localized labels and packages from the connected scrcpy server."""
    from .android_apps import list_apps as enumerate_apps

    return enumerate_apps(controller)
