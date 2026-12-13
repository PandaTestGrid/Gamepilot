"""Bootstrap the headless HappyPerf runtime from a HappyClient checkout or package."""

from __future__ import annotations

import os
import sys
import warnings
from pathlib import Path

_bootstrapped = False
_bootstrapped_dir: Path | None = None
_adb_path: str | None = None


def _log_to_stderr(line: str) -> None:
    try:
        print(str(line), file=sys.stderr, flush=True)
    except Exception:
        pass


def is_bootstrapped() -> bool:
    return _bootstrapped


def bootstrap(client_dir: Path, data_dir: Path | None = None, adb_path: str | None = None) -> None:
    """把 HappyPerf 的 headless 代码接进来：sys.path、cwd、日志、adb 覆盖。

    - ``client_dir`` 是含 ``devices/``、``metric/`` 的 HappyClient 目录（源码或组件内副本）。
    - ``data_dir`` 是插件数据目录；HappyPerf 的 SQLite / 截图 / 日志都落在其下。
    - ``adb_path`` 显式指定 adb，避免用 Perforce 里没有执行位的 bundled adb。
    """
    global _bootstrapped, _bootstrapped_dir, _adb_path

    client_dir = Path(client_dir).resolve()
    if not (client_dir / "devices").is_dir():
        raise RuntimeError(f"HappyPerf 源码目录不完整（缺少 devices/）: {client_dir}")
    if _bootstrapped:
        if _bootstrapped_dir != client_dir:
            raise RuntimeError("采集组件已经用另一个 HappyPerf 目录初始化")
        return

    if data_dir is not None:
        data_dir = Path(data_dir).resolve()
        data_dir.mkdir(parents=True, exist_ok=True)
        os.chdir(data_dir)

    os.environ["HAPPY_PERF_DISABLE_TOOL_USAGE_REPORT"] = "1"
    warnings.filterwarnings("ignore", message="invalid escape sequence", category=SyntaxWarning)

    if str(client_dir) not in sys.path:
        sys.path.insert(0, str(client_dir))
    pure_adb = client_dir / "libs" / "pure-python-adb"
    if pure_adb.is_dir() and str(pure_adb) not in sys.path:
        sys.path.insert(0, str(pure_adb))

    from paths import setup_libs_path

    setup_libs_path()

    from log import set_logger

    set_logger(_log_to_stderr)

    _bootstrapped = True
    _bootstrapped_dir = client_dir
    _adb_path = str(adb_path) if adb_path else None

    if _adb_path:
        from devices.android import utils as android_utils

        android_utils.get_adb_exe = lambda: _adb_path  # type: ignore[assignment]


def adb_path() -> str | None:
    return _adb_path
