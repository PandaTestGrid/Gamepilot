"""Explicit ADB server restart RPC; never inherit subprocess output on RPC stdout."""

from __future__ import annotations

import subprocess
import time
from typing import TYPE_CHECKING, Any

from ..devices import android, proc
from ..devices.adb_server import ADB_SERVER_LOCK, server_address
from ..protocol import METHOD_DEVICE_ADB_RESTART

if TYPE_CHECKING:
    from .session import SessionManager
    from .stdio import RpcServer

RESTART_TIMEOUT = 30.0
COMMAND_TIMEOUT = 10.0


def _output(value: bytes | str | None) -> str:
    if isinstance(value, bytes):
        return value.decode("utf-8", errors="replace").strip()
    return (value or "").strip()


def _command(command: list[str], deadline: float) -> None:
    timeout = min(COMMAND_TIMEOUT, deadline - time.monotonic())
    if timeout <= 0:
        raise RuntimeError("ADB restart timed out before " + command[-1])
    try:
        result = proc.run_capture(command, timeout=timeout, text=False, check=True)
    except subprocess.TimeoutExpired as exc:
        raise RuntimeError(f"ADB {command[-1]} timed out after {timeout:.1f}s ({command[0]})") from exc
    except subprocess.CalledProcessError as exc:
        detail = _output(exc.stderr) or _output(exc.stdout) or "no output"
        raise RuntimeError(f"ADB {command[-1]} failed (exit {exc.returncode}, {command[0]}): {detail[:2000]}") from exc
    except OSError as exc:
        raise RuntimeError(f"Cannot run ADB {command[-1]} ({command[0]}): {exc}") from exc
    # Keep failures meaningful even if a run_capture implementation ignores check.
    if result.returncode:
        detail = _output(result.stderr) or _output(result.stdout) or "no output"
        raise RuntimeError(f"ADB {command[-1]} failed (exit {result.returncode}): {detail[:2000]}")


def register(server: RpcServer, manager: SessionManager) -> None:
    @server.method(METHOD_DEVICE_ADB_RESTART)
    def _restart(_params: dict[str, Any]) -> dict[str, Any]:
        deadline = time.monotonic() + RESTART_TIMEOUT
        if not ADB_SERVER_LOCK.acquire(timeout=RESTART_TIMEOUT):
            raise RuntimeError("ADB restart timed out waiting for another ADB operation")
        try:
            host, port = server_address()
            binary = android._adb_binary()
            command = [binary, "-H", host, "-P", str(port)]
            disconnected = []
            for device_id in list(manager.sessions):
                if device_id.startswith("android:"):
                    # Stop capture/runs and publish device.disconnected BEFORE killing adb.
                    manager.disconnect(device_id)
                    disconnected.append(device_id)
            _command([*command, "kill-server"], deadline)
            _command([*command, "start-server"], deadline)
            return {"ok": True, "adbPath": binary, "disconnectedDeviceIds": disconnected}
        finally:
            ADB_SERVER_LOCK.release()
