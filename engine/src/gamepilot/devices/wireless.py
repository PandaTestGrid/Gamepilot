"""Android 无线调试（adb over Wi-Fi）：mDNS 发现、配对、连接、USB 转 TCP。

PerfDog 的 Android 设备行有 USB / WiFi 两种连接方式，WiFi 走系统「无线调试」；
这里不碰 iOS（iOS 的无线通道不是 adb）与模拟器。所有命令都走**引擎正在用的那份 adb**
（`android._adb_binary()`）和同一个 ADB server 端点（`-H/-P`），避免和发现/重启打架。

参照资料：PerfDog 安装包里有 `mdnsjava`，设备行带 `usb.png` / `wifi.png` /
`wifi-disconnect.png`，Android 11+ 的无线调试本身就是 mDNS 广播的
`_adb-tls-pairing._tcp` / `_adb-tls-connect._tcp`，`adb mdns services` 能直接列出来。
"""

from __future__ import annotations

import re
import subprocess
import time
from typing import Any

from . import android
from .adb_server import server_address
from .proc import run_capture

COMMAND_TIMEOUT = 15.0
CONNECT_ATTEMPTS = 3
CONNECT_RETRY_SECONDS = 0.6

_ADDRESS_RE = re.compile(
    r"^(?P<host>[A-Za-z0-9][A-Za-z0-9.-]*|\d{1,3}(?:\.\d{1,3}){3})(?::(?P<port>\d{1,5}))?$"
)
_PAIR_CODE_RE = re.compile(r"^\d{4,8}$")
_PAIRING_SERVICE = "_adb-tls-pairing._tcp"
_CONNECT_SERVICE = "_adb-tls-connect._tcp"
_CONNECTED_PREFIXES = ("connected to", "already connected to")
_IPV4 = r"(\d{1,3}(?:\.\d{1,3}){3})"


def _adb(*args: str) -> list[str]:
    host, port = server_address()
    return [android._adb_binary(), "-H", host, "-P", str(port), *args]


def _run(args: list[str], timeout: float = COMMAND_TIMEOUT) -> tuple[int, str]:
    try:
        result = run_capture(args, timeout=timeout)
    except (OSError, subprocess.SubprocessError) as exc:
        raise RuntimeError(f"adb 命令执行失败：{exc}") from exc
    return result.returncode, f"{result.stdout or ''}{result.stderr or ''}".strip()


def normalize_address(value: str, *, default_port: int = 5555) -> str:
    """把 `IP` / `IP:端口` 统一成 `host:端口`；格式不对直接报错（避免把 `-l` 之类塞进 argv）。"""
    match = _ADDRESS_RE.match(value.strip())
    if not match:
        raise ValueError(f"地址格式不对：{value!r}（应形如 192.168.1.23:5555）")
    port = int(match.group("port") or default_port)
    if not 1 <= port <= 65535:
        raise ValueError("端口必须在 1–65535 之间")
    return f"{match.group('host')}:{port}"


def _connected(output: str) -> bool:
    lowered = output.lower()
    return any(lowered.startswith(prefix) for prefix in _CONNECTED_PREFIXES)


def scan() -> dict[str, Any]:
    """列出局域网里通过 mDNS 广播的无线调试服务（已配对的可连、未配对的带配对端口）。"""
    code, output = _run(_adb("mdns", "services"))
    if code != 0:
        return {"services": [], "supported": False, "error": output or "adb mdns services 失败"}
    services: list[dict[str, Any]] = []
    for line in output.splitlines():
        parts = line.split()
        if len(parts) < 3:
            continue
        name, service, address = parts[0], parts[1], parts[2]
        if not service.startswith("_adb-tls-"):
            continue
        services.append(
            {
                "name": name,
                "service": service,
                "address": address,
                "pairing": service.startswith(_PAIRING_SERVICE),
                "connect": service.startswith(_CONNECT_SERVICE),
            }
        )
    return {"services": services, "supported": True, "error": None}


def connect(address: str) -> dict[str, Any]:
    """`adb connect`：连一台已配对/已开启无线调试的设备。"""
    target = normalize_address(address)
    _, output = _run(_adb("connect", target))
    return {"ok": _connected(output), "address": target, "message": output}


def pair(address: str, code_text: str) -> dict[str, Any]:
    """`adb pair`：Android 11+ 用手机「无线调试」里显示的配对端口 + 6 位配对码。"""
    if ":" not in address.strip():
        raise ValueError("配对地址要带端口（手机无线调试里显示的 IP:端口）")
    target = normalize_address(address)
    code = code_text.strip()
    if not _PAIR_CODE_RE.match(code):
        raise ValueError("配对码应为 4–8 位数字")
    _, output = _run(_adb("pair", target, code))
    ok = output.lower().startswith("successfully paired")
    return {"ok": ok, "address": target, "message": output}


def _extract_ip(output: str) -> tuple[str, bool] | None:
    """从 `ip route` / `ip addr` 输出里取第一个非回环 IPv4；第二项表示这一行是否属于 wlan。"""
    for line in output.splitlines():
        if "inet6" in line:
            continue
        found = re.search(rf"\bsrc\s+{_IPV4}", line) or re.search(rf"\binet\s+{_IPV4}", line)
        if not found:
            continue
        ip = found.group(1)
        if ip.startswith("127."):
            continue
        return ip, "wlan" in line
    return None


def device_wifi_ip(serial: str) -> str | None:
    """从 `ip route` / `ip addr` 里读设备的 Wi-Fi 地址（优先 wlan，忽略 loopback）。

    兼容不同 Android 版本：`ip route` 不一定有 `dev wlan0` 行，就用 `ip addr show wlan0`。
    """
    fallback: str | None = None
    commands = (
        ("shell", "ip", "route"),
        ("shell", "ip", "-f", "inet", "addr", "show", "wlan0"),
        ("shell", "ip", "addr", "show", "wlan0"),
    )
    for command in commands:
        _, output = _run(_adb("-s", serial, *command))
        found = _extract_ip(output)
        if found is None:
            continue
        ip, on_wlan = found
        if on_wlan or command[-1] == "wlan0":
            return ip
        fallback = fallback or ip
    return fallback


def enable(serial: str, port: int = 5555) -> dict[str, Any]:
    """USB → 无线：先读 Wi-Fi IP，再 `adb tcpip <port>`，最后 `adb connect ip:port`。

    返回后 USB 设备仍可继续用；拔掉 USB 后按返回的地址即可无线连接（ADB 重启前有效）。
    """
    if not serial.strip():
        raise ValueError("缺少设备序列号")
    if not 1 <= port <= 65535:
        raise ValueError("端口必须在 1–65535 之间")
    ip = device_wifi_ip(serial)
    if not ip:
        return {
            "ok": False,
            "address": None,
            "message": "没读到设备的 Wi-Fi IP：确认手机连着 Wi-Fi（不是只插 USB / 只开热点）",
        }
    _, output = _run(_adb("-s", serial, "tcpip", str(port)))
    if "restarting in TCP mode" not in output:
        return {"ok": False, "address": None, "message": output or "切换 TCP 模式失败"}
    target = f"{ip}:{port}"
    last = ""
    for attempt in range(CONNECT_ATTEMPTS):
        _, last = _run(_adb("connect", target))
        if _connected(last):
            return {"ok": True, "address": target, "message": last}
        if attempt + 1 < CONNECT_ATTEMPTS:
            time.sleep(CONNECT_RETRY_SECONDS)
    return {"ok": False, "address": target, "message": last or "连不上，确认电脑和手机在同一局域网"}
