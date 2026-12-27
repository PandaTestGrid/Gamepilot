"""Android 设备控制器：scrcpy H.264 视频通道 + scrcpy 控制通道（触摸/点击/滑动/按键/文本）。

发现 / 枚举 / 多屏解析已拆到 `android_catalog.py`；本模块保留 `AndroidController`
（连接 → `_resolve_display` → scrcpy 首帧 → 输入全走控制通道）以及历史公开名的显式
re-export：测试会直接 `android.xxx` 读取 / monkeypatch（`android.list_displays`、
`android._adb_shell`、`android._port_open` 等），`android_discovery.py`、`env_report.py`、
`devices/__init__.py` 也继续从 `android` 命名空间取。

行为零变化：坐标对外归一化；不降级到 adb 截图 / adb input —— 断流、控制 socket 断了
一律报错让会话重连。
"""

from __future__ import annotations

import contextlib
import logging
import threading
import time
from typing import Any, ClassVar, NoReturn

import numpy as np

from .android_catalog import (
    _ACTIVITY_DISPLAY_RE,
    _ADB_WARNED,
    _DISPLAY_INFO_RE,
    _EMULATOR_ADB_PORTS,
    _EMULATOR_HINTS,
    _MUMU12_ALIAS_PORTS,
    _MUMU12_PORTS,
    _SF_DISPLAY_RE,
    _STATE_MAP,
    _TOP_ACTIVITY_RE,
    ADB_SLOW_SECONDS,
    DisplayInfo,
    _adb_binary,
    _adb_shell,
    _port_open,
    _query_resolution,
    _warn_adb_once,
    classify_kind,
    device_info,
    discover,
    display_devices,
    emulator_ports_to_connect,
    friendly_name,
    list_displays,
    make_device_id,
    make_display_uri,
    make_uri,
    merge_displays,
    parse_display_infos,
    parse_surfaceflinger_displays,
    parse_top_apps,
    parse_wm_size,
)
from .android_catalog import connect_local_emulators as _catalog_connect_local_emulators
from .base import (
    Controller,
    Size,
    register,
    validate_touch_identity,
    validate_touch_owner,
)

logger = logging.getLogger("gamepilot.devices.android")

__all__ = [
    "ADB_SLOW_SECONDS",
    "_ACTIVITY_DISPLAY_RE",
    "_ADB_WARNED",
    "_DISPLAY_INFO_RE",
    "_EMULATOR_ADB_PORTS",
    "_EMULATOR_HINTS",
    "_MUMU12_ALIAS_PORTS",
    "_MUMU12_PORTS",
    "_SF_DISPLAY_RE",
    "_STATE_MAP",
    "_TOP_ACTIVITY_RE",
    "AndroidController",
    "DisplayInfo",
    "_adb_binary",
    "_adb_shell",
    "_port_open",
    "_query_resolution",
    "_warn_adb_once",
    "classify_kind",
    "connect_local_emulators",
    "device_info",
    "discover",
    "display_devices",
    "emulator_ports_to_connect",
    "friendly_name",
    "list_displays",
    "logger",
    "make_device_id",
    "make_display_uri",
    "make_uri",
    "merge_displays",
    "parse_display_infos",
    "parse_surfaceflinger_displays",
    "parse_top_apps",
    "parse_wm_size",
]


def connect_local_emulators(client: Any, listed_serials: set[str], is_open: Any = None) -> bool:
    """给没出现在 adb 里的本机模拟器补 `adb connect`（实现在 `android_catalog`）。

    保留本模块同名入口是刻意的：`tests/test_device_discovery.py` 会
    monkeypatch `android._port_open` 再调 `android.connect_local_emulators`，
    所以这里把**本模块的** `_port_open` 显式传进去，历史 monkeypatch 入口继续生效。
    """
    return _catalog_connect_local_emulators(client, listed_serials, is_open or _port_open)


@register
class AndroidController(Controller):
    """URI: ``Android:///?serial=xxx``。

    画面与控制都只走 scrcpy 的 H.264 视频通道：拿不到首帧、断流、控制 socket 断了
    一律报错让会话重连。没有 adb 截图、也没有 adb input 那套慢速降级。
    """

    scheme = "Android"
    description = "安卓真机/模拟器（adbutils）"

    def __init__(
        self,
        device_id: str = "",
        serial: str = "",
        display: int | str = 0,
        physical: int | str | None = None,
        virtual: str = "",
        new_display: str = "",
        start_app: str = "",
        **options: Any,
    ) -> None:
        super().__init__(device_id or make_device_id(serial), **options)
        self.serial = serial
        self.virtual = virtual
        self.new_display = new_display
        self.start_app = start_app
        if virtual or new_display or start_app:
            from .android_virtual_display import validate_options

            validate_options(virtual, new_display, start_app)
            if display not in (None, "", 0, "0") or physical not in (None, "", 0, "0"):
                raise ValueError("虚拟屏不能指定 display/physical")
        # 主屏不带 display；附屏用物理 id 定位同一窗口，逻辑 id 只供 scrcpy/Android input 使用。
        self.display = int(display) if display not in (None, "", 0, "0") else 0
        self.physical = int(physical) if physical not in (None, "", 0, "0") else None
        self._client_device: Any = None
        self._resolution: Size | None = None
        self._display_info: DisplayInfo | None = None
        self._scrcpy: Any = None
        self._video_error = ""  # 视频断掉的原因：screenshot 直接抛它，不假装还在抓图
        self.channel = "scrcpy"
        self.link_note = ""
        self._last_frame: Any = None
        self._frame_seq = 0  # scrcpy 解码帧号：画面没变时用来复用 JPEG 编码
        self._last_display_check = 0.0
        self._display_check_lock = threading.Lock()
        self._display_check_thread: threading.Thread | None = None
        self._display_check_generation = 0
        self._display_check_error: tuple[Any, int, str] | None = None

    def connect(self) -> None:
        import adbutils

        self._client_device = adbutils.adb.device(serial=self.serial) if self.serial else adbutils.adb.device()
        state = self._client_device.get_state()
        if state != "device":
            raise RuntimeError(f"设备 {self.serial} 状态异常: {state}")
        self._resolution = None
        self._resolve_display()
        self._connected = True
        self._start_scrcpy()

    def _resolve_display(self) -> None:
        """把 URI 里的 `display` 解析成具体那块屏。**解析不到就报错**：

        模拟器的标签页关掉后屏号会被系统回收/重排，静默退回主屏会连到"别的屏"上，
        用户看到的是错的画面却不知道。
        """
        if self.virtual:
            # Created and owned by this scrcpy server, never resolve to the main screen.
            self._display_info = None
            return
        if not self.display and self.physical is None:
            # 多屏模拟器须指定 display，否则可能连到空附屏。
            # 设备列表仍然只给主屏 URI；连接时内部查出主屏的物理 id，scrcpy 明确选它。
            self._display_info = next((item for item in list_displays(str(self.serial)) if item.primary), None)
            return
        # 一旦找到过物理屏，就不要再按旧逻辑屏号猜：那个数字可能已被另一个窗口复用。
        physical = self.physical or (self._display_info.physical_id if self._display_info else None)
        for item in list_displays(str(self.serial)):
            if not item.primary and item.name.lower().startswith("mumuscreen") and not item.top_app:
                # 手输旧 URI / 扫描结果过期时也不能连预分配空槽。
                continue
            if (physical is not None and item.physical_id == physical) or (
                physical is None and (item.id == self.display or item.physical_id == self.display)
            ):
                self._display_info = item
                self.display = item.id
                logger.info("连接屏 %s（%s）", item.id, item.name)
                return
        raise RuntimeError(f"屏幕 {self.display} 没有已打开的应用窗口（或窗口已关闭）；请刷新列表后重新添加")

    def _display_suffix(self) -> str:
        """通道说明里带上屏号，状态栏一眼看出连的是哪块屏。"""
        if self.virtual:
            return f"（虚拟屏 {self.start_app}）"
        if self._display_info is None:
            return ""
        if self._display_info.primary:
            return "（主屏）"
        return f"（屏 {self._display_info.id} {self._display_info.name}）"

    @property
    def resolution(self) -> Size:
        if self._scrcpy is not None and self._scrcpy.canvas_size != (0, 0):
            # scrcpy 生效时画面就是视频画布：坐标必须与画布一致
            return (int(self._scrcpy.canvas_size[0]), int(self._scrcpy.canvas_size[1]))
        if self._resolution is not None:
            # 还没建 scrcpy 时只能按系统报告的尺寸猜（可能没算旋转）。
            return self._resolution
        if self._display_info is not None and not self._display_info.primary and self._display_info.size is not None:
            # 非主屏不能问 `wm size`：它只回答主屏那块
            return self._display_info.size
        if not self._connected or self._client_device is None:
            raise RuntimeError("设备未连接")
        size = parse_wm_size(str(self._client_device.shell("wm size")))
        if size is None:
            raise RuntimeError(f"无法解析设备分辨率（serial={self.serial}）")
        self._resolution = size
        return size

    def screenshot(self) -> np.ndarray:
        """抓一帧（BGR）。只走 scrcpy 视频通道：拿不到画面就抛错，交给会话层重连。"""
        self._validate_capture_target()
        if self._scrcpy is None:
            raise RuntimeError(self._video_error or "scrcpy 视频通道未启动")
        # 非阻塞拿当前帧：scrcpy 只在画面变化时才出帧，静止时等"新帧"会白等一秒
        frame: np.ndarray | None = self._scrcpy.latest_frame(timeout=0.0)
        if frame is None:
            frame = self._scrcpy.latest_frame(timeout=1.0)
        if frame is None:
            self._lose_video("流中断（未收到画面）")
        self._last_frame = frame
        self._frame_seq = int(getattr(self._scrcpy, "frame_id", 0))
        return frame

    def _invalidate_display_check(self) -> None:
        with self._display_check_lock:
            self._display_check_generation += 1
            self._display_check_error = None
            self._last_display_check = 0.0

    def _validate_capture_target(self) -> None:
        """Capture never waits for dumpsys; consume failures only on its own thread."""
        channel = self._scrcpy
        if channel is None:
            return
        if not channel.alive:
            self._lose_video("流中断")
        info = self._display_info
        with self._display_check_lock:
            pending = self._display_check_error
            self._display_check_error = None
            generation = self._display_check_generation
        if pending is not None and pending[0] is channel and pending[1] == generation and self._scrcpy is channel:
            self._lose_video(pending[2])
        if info is None or info.primary or info.physical_id is None:
            return
        with self._display_check_lock:
            if self._scrcpy is not channel or self._display_check_generation != generation:
                return
            if self._display_check_thread is not None or time.monotonic() - self._last_display_check < 3.0:
                return
            self._last_display_check = time.monotonic()
            serial = str(self.serial)

            def check() -> None:
                reason = None
                try:
                    dump = _adb_shell(serial, "dumpsys", "display")
                    screens = parse_display_infos(dump) if dump else {}
                    if screens:
                        current = screens.get(info.physical_id)
                        if current is None:
                            reason = "目标屏已关闭；请刷新窗口列表后重新添加"
                        elif current[0] != info.id:
                            reason = "屏号已变化，请刷新窗口列表后重新添加"
                except Exception:
                    # A failed probe is not evidence that the physical display closed.
                    logger.debug("后台屏幕核对失败", exc_info=True)
                finally:
                    with self._display_check_lock:
                        if (
                            reason
                            and self._scrcpy is channel
                            and self._display_info is info
                            and self._display_check_generation == generation
                        ):
                            self._display_check_error = (channel, generation, reason)
                        self._display_check_thread = None

            thread = threading.Thread(target=check, name="android-display-check", daemon=True)
            self._display_check_thread = thread
            try:
                thread.start()
            except Exception:
                self._display_check_thread = None
                raise

    def _validate_scrcpy_target(self, *, force: bool = False) -> None:
        """活的视频流也要核对物理屏：MuMu 重排逻辑 id 后，旧 server 可能继续推错屏。"""
        info = self._display_info
        if self._scrcpy is None:
            return
        if not self._scrcpy.alive:
            self._lose_video("流中断")
        if info is None or info.primary or info.physical_id is None:
            return
        now = time.monotonic()
        if not force and now - self._last_display_check < 3.0:
            return
        self._last_display_check = now
        dump = _adb_shell(str(self.serial), "dumpsys", "display")
        if not dump:
            return  # 本次枚举失败不能据此判定已关闭；下次核对继续尝试
        screens = parse_display_infos(dump)
        if not screens:
            return
        current = screens.get(info.physical_id)
        if current is None:
            self._lose_video("目标屏已关闭；请刷新窗口列表后重新添加")
        if current[0] != info.id:
            # 逻辑屏号变了就不能再读旧 display_id 上的帧：重连时按新 id 重建服务
            self._lose_video("屏号已变化，请刷新窗口列表后重新添加")

    def _open_scrcpy(self, bit_rate: int | None = None) -> Any:
        """起一条 scrcpy 通道并等到首帧；失败时关干净再抛。"""
        from .scrcpy import ScrcpyChannel, find_server_jar

        jar = find_server_jar()  # 缺失或版本不符会抛出带操作提示的 RuntimeError
        extra = {"bit_rate": bit_rate} if bit_rate is not None else {}
        if self.virtual:
            extra.update(new_display=self.new_display, start_app=self.start_app)
        channel = ScrcpyChannel(
            serial=str(self.serial),
            adb_path=self._adb_binary(),
            server_jar=jar,
            # 非主屏：只镜像这块屏，视频与触控都跟着走
            display_id=self._display_info.id if self._display_info is not None else None,
            **extra,
        )
        try:
            channel.start()
            # 首帧不能只等 2s：MuMu 编码器初始化（尤其刚有残留 server 占着编码器时）
            # 经常要 1~6s，等太短会把慢连接误判成失败，而每次误判又可能留下一个
            # 抢编码器的 server。上限在 ScrcpyChannel 里，可用环境变量调。
            first_frame_timeout = float(getattr(channel, "first_frame_timeout", 5.0))
            first = channel.latest_frame(timeout=first_frame_timeout)
            if first is None:
                reason = str(getattr(channel, "error", "") or "").strip()
                detail = (
                    f"（{first_frame_timeout:g}s 内没解码出画面，{reason}）"
                    if reason
                    else f"（{first_frame_timeout:g}s 内没解码出画面）"
                )
                raise RuntimeError(f"视频首帧未到{detail}")
            return channel, first
        except Exception:
            with contextlib.suppress(Exception):
                channel.close()
            raise

    def _start_scrcpy(self) -> None:
        """必须收到第一张解码帧才算连接成功：拿不到画面直接报错，不降级到 adb 截图。

        先用配置码率（默认 20M，可被 GAMEPILOT_SCRCPY_BITRATE 覆盖）；如果模拟器编码器
        不接受，自动回退 8M 再试一次 —— 避免"为了画质调高码率"反而连不上。
        """
        self._invalidate_display_check()
        errors: list[str] = []
        started: tuple[Any, Any] | None = None
        for bit_rate in (None, 8_000_000):
            try:
                started = self._open_scrcpy(bit_rate)
                break
            except Exception as exc:
                errors.append(str(exc))
                logger.warning("scrcpy 启动失败（码率 %s）：%s", bit_rate or "默认", exc)
        if started is None:
            self._scrcpy = None
            # 两个码率重试常常是同一条错误（比如 server 缺失/版本不符），去重后再给用户看
            self._video_error = "scrcpy 投屏启动失败：" + "；".join(dict.fromkeys(errors))
            self.link_note = f"{self._video_error}{self._display_suffix()}"
            raise RuntimeError(self._video_error)
        channel, first = started
        self._last_frame = first
        self._frame_seq = int(channel.frame_id)
        self._scrcpy = channel
        self._video_error = ""
        self.link_note = f"scrcpy {channel.video_size[0]}×{channel.video_size[1]}{self._display_suffix()}"
        logger.info("投屏通道: scrcpy %s (码率 %s)", channel.video_size, getattr(channel, "bit_rate", "?"))

    def _lose_video(self, reason: str) -> NoReturn:
        """视频通道没了就彻底断开：清掉通道并抛错，让会话报 failed 触发重连。

        以前这里会悄悄改成 ADB 截图继续跑，等于用 1.8fps 的画面冒充投屏；
        现在只有 scrcpy 这一条路，断了就明说，让界面重连。
        """
        channel = self._scrcpy
        self._scrcpy = None
        self._last_frame = None
        self._resolution = None
        if channel is not None:
            with contextlib.suppress(Exception):
                channel.close()
        if self._display_info is not None:
            with contextlib.suppress(RuntimeError):
                self._resolve_display()  # 标签页重排后，输入目标的逻辑 id 也要跟着更新
        self.channel = "scrcpy"
        self._video_error = f"scrcpy 视频{reason}，请重连设备{self._display_suffix()}"
        self.link_note = self._video_error
        logger.warning(self.link_note)
        raise RuntimeError(self._video_error)

    def _require_control(self) -> Any:
        """输入必须走 scrcpy 控制通道：没有通道直接报错，不再降级到 adb input。"""
        if self._scrcpy is None:
            raise RuntimeError(self._video_error or "scrcpy 视频通道未启动，请重连设备")
        return self._scrcpy

    def _lose_control(self, exc: BaseException) -> NoReturn:
        """控制 socket 断了就报错重连：不再拿 adb input 顶上（那会把延迟藏起来）。"""
        channel = self._scrcpy
        self._scrcpy = None
        if channel is not None:
            with contextlib.suppress(Exception):
                channel.close()
        self.channel = "scrcpy"
        self._video_error = f"scrcpy 控制通道断开（{exc}），请重连设备{self._display_suffix()}"
        self.link_note = self._video_error
        logger.warning(self.link_note)
        raise RuntimeError(self._video_error)

    @property
    def link_fps(self) -> float:
        return float(getattr(self._scrcpy, "fps", 0.0)) if self._scrcpy is not None else 0.0

    def to_dict(self) -> dict[str, Any]:
        data = super().to_dict()
        data.update({"channel": self.channel, "linkNote": self.link_note, "linkFps": round(self.link_fps, 1)})
        return data

    def close(self) -> None:
        self._invalidate_display_check()
        if self._scrcpy is not None:
            try:
                self._scrcpy.close()
            except Exception:
                logger.debug("关闭 scrcpy 通道失败", exc_info=True)
            self._scrcpy = None
        super().close()

    def _adb_binary(self) -> str:
        cached = getattr(self, "_adb_path", None)
        if cached:
            return str(cached)
        import shutil

        try:
            import adbutils

            path = adbutils.adb_path()
        except Exception:
            path = shutil.which("adb") or "adb"
        self._adb_path = path
        return str(path)

    def _to_pixels(self, x: float, y: float) -> tuple[int, int]:
        width, height = self.resolution
        return round(x * width), round(y * height)

    @property
    def max_touch_points(self) -> int:
        channel = self._scrcpy
        if not self._connected or channel is None or not channel.alive:
            return 0
        return int(getattr(channel, "max_touch_points", 0))

    def touch_down(self, x: float, y: float, *, pointer_id: int, owner: str) -> None:
        validate_touch_identity(pointer_id, owner)
        self._validate_scrcpy_target(force=True)
        channel = self._require_control()
        try:
            channel.touch_down(x, y, pointer_id=pointer_id, owner=owner)
        except (BrokenPipeError, ConnectionError, OSError) as exc:
            self._lose_control(exc)

    def touch_move(self, x: float, y: float, *, pointer_id: int, owner: str) -> None:
        validate_touch_identity(pointer_id, owner)
        self._validate_scrcpy_target()
        channel = self._require_control()
        try:
            channel.touch_move(x, y, pointer_id=pointer_id, owner=owner)
        except (BrokenPipeError, ConnectionError, OSError) as exc:
            self._lose_control(exc)

    def touch_up(self, *, pointer_id: int, owner: str) -> None:
        validate_touch_identity(pointer_id, owner)
        channel = self._require_control()
        try:
            channel.touch_up(pointer_id=pointer_id, owner=owner)
        except (BrokenPipeError, ConnectionError, OSError) as exc:
            self._lose_control(exc)

    def release_touches(self, *, owner: str | None = None) -> None:
        if owner is not None:
            validate_touch_owner(owner)
        channel = self._scrcpy
        if channel is None:
            return
        try:
            channel.release_touches(owner=owner)
        except (BrokenPipeError, ConnectionError, OSError) as exc:
            self._lose_control(exc)

    def touch(self, phase: str, x: float, y: float) -> None:
        """实时触控事件（down/move/up）：只走 scrcpy 控制通道。"""
        if phase == "down":
            self._validate_scrcpy_target(force=True)
        channel = self._require_control()
        try:
            channel.touch(phase, x, y)
        except (BrokenPipeError, ConnectionError, OSError) as exc:
            self._lose_control(exc)

    def click(
        self,
        x: float,
        y: float,
        duration: float = 0.05,
        path: list[tuple[float, float]] | None = None,
    ) -> None:
        self._validate_scrcpy_target(force=True)
        channel = self._require_control()
        try:
            channel.click(x, y, duration=duration, path=path)
        except (BrokenPipeError, ConnectionError, OSError) as exc:
            self._lose_control(exc)

    def swipe(
        self,
        x1: float,
        y1: float,
        x2: float,
        y2: float,
        duration: float = 0.3,
        path: list[tuple[float, float]] | None = None,
    ) -> None:
        self._validate_scrcpy_target(force=True)
        channel = self._require_control()
        try:
            channel.swipe(x1, y1, x2, y2, duration=duration, path=path)
        except (BrokenPipeError, ConnectionError, OSError) as exc:
            self._lose_control(exc)

    # 常用按键（scrcpy 控制通道注入 keycode）
    KEYCODES: ClassVar[dict[str, int]] = {
        "back": 4,
        "home": 3,
        "recents": 187,
        "menu": 82,
        "power": 26,
        "volume_up": 24,
        "volume_down": 25,
        "volume_mute": 164,
        "enter": 66,
        "delete": 67,
    }

    def press(self, name: str) -> None:
        """按一个功能键（back/home/recents/power/volume_up/volume_down/enter/delete）。"""
        normalized = name.strip().lower()
        name = {"backspace": "delete", "del": "delete", "return": "enter"}.get(normalized, normalized)
        keycode = self.KEYCODES.get(name)
        if keycode is None:
            raise ValueError(f"不支持的按键: {name}（可用: {', '.join(sorted(self.KEYCODES))}）")
        self._validate_scrcpy_target(force=True)
        channel = self._require_control()
        try:
            channel.key(keycode)
        except (BrokenPipeError, ConnectionError, OSError) as exc:
            self._lose_control(exc)

    def key(self, name: str) -> None:
        self.press(name)

    def key_event(self, action: str, keycode: int, repeat: int = 0, metastate: int = 0) -> None:
        """实时键盘单次事件：只允许 scrcpy，不合成 adb 按键。"""
        from .scrcpy import validate_key_event

        validate_key_event(action, keycode, repeat, metastate)
        self._validate_scrcpy_target()
        channel = self._require_control()
        try:
            channel.key_event(action, keycode, repeat=repeat, metastate=metastate)
        except (BrokenPipeError, ConnectionError, OSError) as exc:
            self._lose_control(exc)

    def scroll(self, x: float, y: float, hscroll: float, vscroll: float, buttons: int = 0) -> None:
        """鼠标滚轮原生 scrcpy 事件，不用滑动手势模拟。"""
        self._validate_scrcpy_target()
        channel = self._require_control()
        try:
            channel.scroll(x, y, hscroll, vscroll, buttons=buttons)
        except (BrokenPipeError, ConnectionError, OSError) as exc:
            self._lose_control(exc)

    def clipboard_copy(self) -> str:
        """Explicit Android COPY via scrcpy; no cached or host clipboard fallback."""
        if not self._connected:
            raise RuntimeError("设备未连接")
        self._validate_scrcpy_target()
        return self._require_control().clipboard_copy()

    def screen_power(self, on: bool) -> None:
        if type(on) is not bool:
            raise ValueError("on 必须是布尔值")
        if not self._connected:
            raise RuntimeError("设备未连接")
        self._validate_scrcpy_target()
        channel = self._require_control()
        try:
            channel.screen_power(on)
        except (ConnectionError, OSError) as exc:
            self._lose_control(exc)

    def realtime_text(self, value: str) -> None:
        """实时文本原样发送（包括空格、换行），不做 strip 或 adb 转义。"""
        if not isinstance(value, str):
            raise ValueError("value 必须是字符串")
        self._validate_scrcpy_target()
        channel = self._require_control()
        try:
            channel.realtime_text(value)
        except (BrokenPipeError, ConnectionError, OSError) as exc:
            self._lose_control(exc)

    def text(self, value: str) -> None:
        """输入一段文本：走 scrcpy 的 INJECT_TEXT，不调 adb。"""
        self._validate_scrcpy_target(force=True)
        channel = self._require_control()
        try:
            channel.text(value)
        except (BrokenPipeError, ConnectionError, OSError) as exc:
            self._lose_control(exc)

    def launch_app(self, identifier: str) -> None:
        from .android_app_control import launch_app

        launch_app(self, identifier)

    def stop_app(self, identifier: str) -> None:
        from .android_app_control import stop_app

        stop_app(self, identifier)

    def shell(self, command: str) -> str:
        if self._client_device is None:
            raise RuntimeError("设备未连接")
        output = self._client_device.shell(command)
        return output if isinstance(output, str) else str(output)
