"""ADB server lifecycle coordination shared by discovery, connections and restart."""

from __future__ import annotations

import os
import threading

# Never hold this while waiting for track-devices frames: that socket is long lived.
# Reentrant because discovery callbacks can synchronously query the device list.
ADB_SERVER_LOCK = threading.RLock()


def server_address() -> tuple[str, int]:
    """Use the same endpoint for the discovery socket and lifecycle commands."""
    host = os.environ.get("ANDROID_ADB_SERVER_HOST", "127.0.0.1")
    try:
        port = int(os.environ.get("ANDROID_ADB_SERVER_PORT", "5037"))
    except ValueError as exc:
        raise ValueError("ANDROID_ADB_SERVER_PORT must be an integer between 1 and 65535") from exc
    if not 1 <= port <= 65535:
        raise ValueError("ANDROID_ADB_SERVER_PORT must be between 1 and 65535")
    return host, port
