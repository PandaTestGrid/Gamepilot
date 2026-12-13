"""Descendant and thread lifecycle checks using a tiny real worker."""

from __future__ import annotations

import ctypes
import os
import time

import pytest
from test_components import make_zip

pytest_plugins = ["test_components"]


def _alive(pid):
    if os.name == "nt":
        kernel = ctypes.WinDLL("kernel32", use_last_error=True)
        kernel.OpenProcess.restype = ctypes.c_void_p
        kernel.OpenProcess.argtypes = [ctypes.c_ulong, ctypes.c_int, ctypes.c_ulong]
        kernel.GetExitCodeProcess.argtypes = [ctypes.c_void_p, ctypes.POINTER(ctypes.c_ulong)]
        kernel.CloseHandle.argtypes = [ctypes.c_void_p]
        handle = kernel.OpenProcess(0x1000, False, pid)
        if not handle:
            return False
        code = ctypes.c_ulong()
        kernel.GetExitCodeProcess(handle, ctypes.byref(code))
        kernel.CloseHandle(handle)
        return code.value == 259
    try:
        os.kill(pid, 0)
    except ProcessLookupError:
        return False
    return True


@pytest.mark.skipif(os.name != "nt", reason="Windows job object descendant lifecycle")
def test_stop_kills_descendant(manager, tmp_path):
    manager.install(make_zip(tmp_path))
    response = manager.infer("echo", {"spawn": True})
    child = response["input"]["child"]
    assert _alive(child)
    manager.stop("echo")
    deadline = time.monotonic() + 3
    while _alive(child) and time.monotonic() < deadline:
        time.sleep(0.025)
    assert not _alive(child)


@pytest.mark.skipif(os.name != "nt", reason="Windows job object descendant lifecycle")
def test_idle_parent_crash_kills_descendant(manager, tmp_path):
    manager.install(make_zip(tmp_path))
    response = manager.infer("echo", {"spawn": True})
    child = response["input"]["child"]
    worker = manager._states["echo"].worker
    worker.process.kill()
    deadline = time.monotonic() + 3
    while _alive(child) and time.monotonic() < deadline:
        time.sleep(0.025)
    assert not _alive(child)
