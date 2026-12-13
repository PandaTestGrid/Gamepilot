"""Official scrcpy list-only app enumeration, without opening a mirror session."""

from __future__ import annotations

import re
from typing import Any

from .proc import run_capture
from .scrcpy import SCRCPY_VERSION

_PACKAGE = r"[A-Za-z_][A-Za-z0-9_]*(?:\.[A-Za-z_][A-Za-z0-9_]*)*"
_ROW = re.compile(r"^ [*-] (.*)$")
_INLINE = re.compile(rf"^(.*?)\s+({_PACKAGE})$")
_CONTINUATION = re.compile(rf"^ {{34}}({_PACKAGE})$")
_REMOTE_JAR = re.compile(r"/data/local/tmp/gamepilot-scrcpy-[0-9a-f]{8}\.jar")


def parse_apps(output: str) -> list[dict[str, str]]:
    """Parse LogUtils.buildAppListMessage(), including its >=30 UTF-16 wrap."""
    lines = output.splitlines()
    headers = [i for i, line in enumerate(lines) if line.strip() in (
        "List of apps:", "[server] INFO: List of apps:", "INFO: List of apps:"
    )]
    if len(headers) != 1:
        raise RuntimeError("scrcpy 未返回有效的应用列表")
    apps: list[dict[str, str]] = []
    seen: set[str] = set()
    pending: str | None = None
    entries = lines[headers[0] + 1:]
    for index, line in enumerate(entries):
        if not line.strip():
            continue
        if pending is not None:
            continuation = _CONTINUATION.fullmatch(line)
            if continuation is None:
                raise RuntimeError("scrcpy 应用列表的包名续行无效")
            name, package = pending, continuation[1]
            pending = None
        else:
            row = _ROW.fullmatch(line)
            if row is None:
                raise RuntimeError("scrcpy 应用列表包含无法识别的输出")
            body = row[1]
            inline = _INLINE.fullmatch(body)
            # Short labels are padded to column 30; long ones put the package on
            # the next line. Check UTF-16 units (Java String.length), not len().
            if (
                inline is not None
                and not (index + 1 < len(entries) and _CONTINUATION.fullmatch(entries[index + 1]))
                and len(inline[1].encode("utf-16-le")) // 2 < 30
                and len(body[:inline.start(2)].encode("utf-16-le")) // 2 == 31
            ):
                name, package = inline[1].rstrip(), inline[2]
            else:
                pending = body.rstrip()
                if len(pending.encode("utf-16-le")) // 2 < 30:
                    raise RuntimeError("scrcpy 应用列表缺少有效包名")
                continue
        if not name or package in seen:
            raise RuntimeError("scrcpy 应用列表包含空名称或重复包名")
        seen.add(package)
        apps.append({"name": name, "packageName": package})
    if pending is not None:
        raise RuntimeError("scrcpy 应用列表缺少包名续行")
    # A header with no rows is the official representation of a genuinely empty
    # list. Missing headers, command errors and malformed rows never become [].
    return apps


def list_apps(controller: Any) -> list[dict[str, str]]:
    channel = controller._scrcpy
    remote = getattr(channel, "_remote_jar", None)
    if channel is None or not isinstance(remote, str) or not _REMOTE_JAR.fullmatch(remote):
        raise RuntimeError("已连接设备没有可用的 scrcpy server")
    # Reuse this connection's actual executable and already-pushed server jar.
    # cleanup=false prevents the list-only process from unlinking the live jar.
    result = run_capture(
        [channel.adb_path, "-s", str(controller.serial), "shell", f"CLASSPATH={remote}",
         "app_process", "/", "com.genymobile.scrcpy.Server", SCRCPY_VERSION,
         "list_apps=true", "cleanup=false", "log_level=info"],
        timeout=30, text=False,
    )
    output = result.stdout.decode("utf-8")
    errors = result.stderr.decode("utf-8")
    if result.returncode:
        raise RuntimeError(errors.strip() or output.strip() or "无法枚举 Android 应用")
    # Ln prints the list on stdout; stderr may contain Android runtime warnings.
    return parse_apps(output)
