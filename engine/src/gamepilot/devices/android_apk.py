"""Install one explicitly selected local APK on an already connected Android device."""

from __future__ import annotations

import subprocess
from pathlib import Path
from typing import Any

INSTALL_TIMEOUT_SECONDS = 180
_MAX_ERROR_CHARS = 2000


def validate_apk_path(value: Any) -> Path:
    """Accept a regular local .apk only; never download or unpack split bundles."""
    if not isinstance(value, str) or not value.strip() or "\0" in value:
        raise ValueError("path 必须是本地 APK 文件路径")
    path = Path(value)
    if path.suffix.lower() != ".apk":
        raise ValueError("仅支持单个 .apk 文件，不支持 .apks/.xapk/.apkm 分包")
    try:
        path = path.resolve(strict=True)
        if not path.is_file():
            raise ValueError("APK 路径必须是普通文件")
    except (OSError, RuntimeError) as exc:
        raise ValueError("APK 文件不存在或无法访问") from exc
    return path


def _install_target(controller: Any) -> tuple[str, str]:
    if str(getattr(controller, "scheme", "")).lower() != "android" or getattr(controller, "channel", None) != "scrcpy":
        raise RuntimeError("仅支持已连接的 Android scrcpy 会话")
    channel = getattr(controller, "_scrcpy", None)
    if not getattr(controller, "_connected", False) or channel is None or not channel.alive:
        raise RuntimeError("Android scrcpy 设备未连接")
    # Use the binary belonging to this active transport, not a PATH lookup or a
    # fresh adb client that could silently address another device.
    serial = getattr(controller, "serial", None)
    adb_path = getattr(channel, "adb_path", None)
    if not isinstance(serial, str) or not serial.strip() or "\0" in serial:
        raise RuntimeError("Android 设备缺少 serial")
    if not isinstance(adb_path, str) or not adb_path.strip() or "\0" in adb_path:
        raise RuntimeError("Android scrcpy 会话缺少 adb 路径")
    return adb_path, serial


def _output_detail(stdout: str | bytes | None, stderr: str | bytes | None) -> str:
    def text(value: str | bytes | None) -> str:
        return value.decode("utf-8", errors="replace") if isinstance(value, bytes) else value or ""

    return "\n".join(part.strip() for part in (text(stdout), text(stderr)) if part.strip())[:_MAX_ERROR_CHARS]


def install_apk(controller: Any, path: str) -> None:
    """Replace/install only; no shell, downgrade, launch, or session creation."""
    apk = validate_apk_path(path)
    adb_path, serial = _install_target(controller)
    try:
        result = subprocess.run(
            [adb_path, "-s", serial, "install", "-r", str(apk)],
            shell=False,
            capture_output=True,
            text=True,
            encoding="utf-8",
            errors="replace",
            timeout=INSTALL_TIMEOUT_SECONDS,
            check=False,
            creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0),
        )
    except subprocess.TimeoutExpired as exc:
        detail = _output_detail(exc.stdout, exc.stderr)
        raise RuntimeError(f"APK 安装超时（{INSTALL_TIMEOUT_SECONDS} 秒）" + (f": {detail}" if detail else "")) from exc
    except OSError as exc:
        raise RuntimeError(f"无法运行 adb 安装 APK: {exc}") from exc
    detail = _output_detail(result.stdout, result.stderr)
    lines = (result.stdout or "").splitlines()
    combined = f"{result.stdout or ''}\n{result.stderr or ''}"
    if result.returncode != 0 or not any(line.strip() == "Success" for line in lines) or "Failure" in combined:
        raise RuntimeError(f"APK 安装失败: {detail or 'adb 未返回 Success'}")
