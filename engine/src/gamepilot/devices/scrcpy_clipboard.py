"""Explicit scrcpy 3.3.4 clipboard requests; no background clipboard synchronization."""

from __future__ import annotations

import math
import select
import socket
import struct
import threading
import time
from collections.abc import Callable

MSG_GET_CLIPBOARD = 8
COPY_KEY_COPY = 1
# DeviceMessageWriter.java: 256 KiB message, type + u32 length.
DEVICE_CLIPBOARD_MAX_LENGTH = (1 << 18) - 5


class ClipboardReader:
    """The sole control receive owner, active only for an explicit copy.

    Autosync MUST be disabled on the server. GET_CLIPBOARD has no request ID:
    after an uncertain send/read, quarantine copy until reconnect so a delayed
    reply can never satisfy the next request. ACK and UHID messages are skipped.
    Never acquire the channel send lock while waiting for a device message.
    """

    def __init__(self) -> None:
        self._lock = threading.Lock()
        self._error: str | None = None

    def copy(self, sock: socket.socket, send: Callable[[bytes], None], timeout: float = 2.0) -> str:
        if type(timeout) not in (int, float) or not math.isfinite(timeout) or not 0 < timeout <= 10:
            raise ValueError("clipboard timeout must be finite and in (0, 10]")
        deadline = time.monotonic() + timeout
        if not self._lock.acquire(timeout=timeout):
            raise TimeoutError("scrcpy clipboard copy busy")
        try:
            if self._error is not None:
                raise ConnectionError(self._error)
            if time.monotonic() >= deadline:
                raise TimeoutError("scrcpy clipboard copy busy")
            try:
                send(bytes((MSG_GET_CLIPBOARD, COPY_KEY_COPY)))
                while True:
                    kind = self._read(sock, 1, deadline)[0]
                    if kind == 0:
                        length = struct.unpack(">I", self._read(sock, 4, deadline))[0]
                        if length > DEVICE_CLIPBOARD_MAX_LENGTH:
                            raise ValueError("scrcpy clipboard response exceeds protocol limit")
                        return self._read(sock, length, deadline).decode("utf-8")
                    if kind == 1:  # ACK_CLIPBOARD: u64 sequence
                        self._read(sock, 8, deadline)
                    elif kind == 2:  # UHID_OUTPUT: u16 id, u16 length, data
                        _, length = struct.unpack(">HH", self._read(sock, 4, deadline))
                        self._read(sock, length, deadline)
                    else:
                        raise ValueError(f"unknown scrcpy device message: {kind}")
            except Exception:
                self._error = "scrcpy clipboard response uncertain; reconnect device before copying again"
                raise
        finally:
            self._lock.release()

    @staticmethod
    def _read(sock: socket.socket, size: int, deadline: float) -> bytes:
        data = bytearray()
        while len(data) < size:
            remaining = deadline - time.monotonic()
            if remaining <= 0 or not select.select([sock], [], [], remaining)[0]:
                raise TimeoutError("scrcpy clipboard copy timed out")
            chunk = sock.recv(size - len(data))
            if not chunk:
                raise ConnectionError("scrcpy control disconnected during clipboard copy")
            data.extend(chunk)
        return bytes(data)
