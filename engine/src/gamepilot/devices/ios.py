"""iOS ≥ 17.4 设备层入口：控制器（DVT 截图 + HID + QuickTime 兜底）与隧道额度。

拆分（行为零变化）：
- `ios_catalog.py`：设备发现、版本门控、界面方向/坐标换算、lockdown 截图尺寸读取；
- `ios_tunnel.py`：`TunnelSession`（RSD 隧道 + DVT 截图）与库级隧道清理工具；
- `ios_hid.py`：`HidBridge`（触摸/按键/文本）与 Indigo 按键表；
- 本模块保留：**进程级隧道额度与全局状态**（测试直接改写 `_TUNNEL_SLOT` / `_LIVE_SESSION`）、
  `screen_size` 的进程内缓存、`IosController`（连接/采集/QuickTime 降级/控制），
  以及历史模块级名的显式 re-export。

不用 QuickTime/ffmpeg 采集（macOS 无 Continuity 声明时不可见；iOS 26 上隧道投屏需 27+）。
不切 USB 配置（配置 2 会断 usbmux）。`UserspaceRsdTunnel` 每进程一台设备。
"""

from __future__ import annotations

import asyncio
import logging
import sys
import threading
import time
from typing import Any

import numpy as np

from . import ios_usb
from .base import (
    SUPPORTED_KEYS,
    Controller,
    DeviceInfo,
    Size,
    register,
)
from .ios_catalog import _LANDSCAPE_CODES as _LANDSCAPE_CODES
from .ios_catalog import IOS_MIN_VERSION as IOS_MIN_VERSION
from .ios_catalog import KIND_IOS as KIND_IOS
from .ios_catalog import ORIENT_LANDSCAPE_LEFT as ORIENT_LANDSCAPE_LEFT
from .ios_catalog import ORIENT_LANDSCAPE_RIGHT as ORIENT_LANDSCAPE_RIGHT
from .ios_catalog import ORIENT_PORTRAIT as ORIENT_PORTRAIT
from .ios_catalog import ORIENT_PORTRAIT_UPSIDE_DOWN as ORIENT_PORTRAIT_UPSIDE_DOWN
from .ios_catalog import ORIENTATION_NAMES as ORIENTATION_NAMES
from .ios_catalog import IosDevice as IosDevice
from .ios_catalog import _collect_transports as _collect_transports
from .ios_catalog import _pymobiledevice3_cli as _pymobiledevice3_cli
from .ios_catalog import _read_lockdown_info as _read_lockdown_info
from .ios_catalog import _read_screen_size as _read_screen_size
from .ios_catalog import _version_tuple as _version_tuple
from .ios_catalog import discover as _catalog_discover
from .ios_catalog import effective_orientation as effective_orientation
from .ios_catalog import list_devices as list_devices
from .ios_catalog import normalize_udid as normalize_udid
from .ios_catalog import orient_screenshot as orient_screenshot
from .ios_catalog import to_digitizer as to_digitizer
from .ios_catalog import version_known as version_known
from .ios_catalog import version_supported as version_supported
from .ios_hid import (
    DIGITIZER_MAX as DIGITIZER_MAX,
)
from .ios_hid import HID_CALL_TIMEOUT as HID_CALL_TIMEOUT
from .ios_hid import (
    NAMED_BUTTONS as NAMED_BUTTONS,
)
from .ios_hid import (
    TOUCH_GATE_BLOCKED as TOUCH_GATE_BLOCKED,
)
from .ios_hid import (
    HidBridge as HidBridge,
)
from .ios_hid import (
    touch_gate_message as touch_gate_message,
)
from .ios_mux import MuxBridge
from .ios_qt import QuickTimeCapture
from .ios_tunnel import PHONE_REJECTED as PHONE_REJECTED
from .ios_tunnel import (
    TunnelSession as TunnelSession,
)
from .ios_tunnel import (
    _active_tunnel_handle,
    _clear_dead_stack,
    _reset_tunnel_globals,
    _run_isolated,
    _stale_tunnel_message,
    _userspace_tunnel_released,
    contextlib_suppress,
)
from .ios_tunnel import _friendly_tunnel_error as _friendly_tunnel_error
from .ios_tunnel import asyncio_sleep as asyncio_sleep
from .ios_tunnel import is_phone_rejection as is_phone_rejection

logger = logging.getLogger("gamepilot.devices.ios")


# 用户态隧道（PyTCP 的栈）是**进程级单例**：一个引擎进程同时只能带一台 iOS 设备（见模块 docstring）。
# 这里记着"谁在用这个额度"，第二台在碰隧道**之前**就给出人话原因，而不是把 pymobiledevice3 的
# 英文异常（a userspace tunnel is already active in this process）糊到界面上。
_TUNNEL_SLOT: tuple[str, str] | None = None  # (udid, 显示名)
_TUNNEL_SLOT_LOCK = threading.Lock()

# 额度只是"许可证"：它不保证库那边的隧道真的拆掉了（start 超时/没出帧时最容易漏）。
# `_LIVE_SESSION` 才是"谁真的握着 PyTCP 那条隧道"——下一次同设备连接要能先把它收掉。
_LIVE_SESSION: TunnelSession | None = None
_LIVE_LOCK = threading.Lock()

# 建隧道/拆隧道一次只允许一个：pymobiledevice3 的单例检查在各自的事件循环里，
# 跨会话（两套事件循环）没有互斥，必须由我们串起来。
_TUNNEL_TRANSITION_LOCK = threading.RLock()


def _userspace_tunnel_active() -> bool:
    """以**库的实际状态**为准判断进程里还有没有用户态隧道。

    不能只看 `_TUNNEL_SLOT`：额度在 `close()` 里已经还了、库里的单例却还挂着的时候，
    下一次连接会绕过额度直接撞上英文异常。
    """
    module = sys.modules.get("pymobiledevice3.remote.userspace_tunnel")
    if module is None:
        return False
    return _active_tunnel_handle() is not None or bool(getattr(module, "USERSPACE_ACTIVE", False))


def _wait_userspace_released(timeout: float) -> bool:
    """等库那边把隧道放掉（close 可能正把最后一个协程收尾）。"""
    deadline = time.time() + timeout
    while True:
        if not _userspace_tunnel_active():
            return True
        if time.time() >= deadline:
            return False
        time.sleep(0.05)


def _live_session() -> TunnelSession | None:
    with _LIVE_LOCK:
        return _LIVE_SESSION


def _set_live_session(session: TunnelSession) -> TunnelSession | None:
    """登记"现在谁握着隧道"，返回被顶掉的上一个会话。"""
    global _LIVE_SESSION
    with _LIVE_LOCK:
        previous, _LIVE_SESSION = _LIVE_SESSION, session
        return previous


def _clear_live_session(session: TunnelSession) -> None:
    global _LIVE_SESSION
    with _LIVE_LOCK:
        if _LIVE_SESSION is session:
            _LIVE_SESSION = None


def _force_release_stale_tunnel(udid: str) -> None:
    """把同一台设备遗留的用户态隧道彻底拆掉（幂等，没残留就立刻返回）。

    pymobiledevice3 是进程级单例，而且 PyTCP 的 ARP/会话 worker 必须在**创建它的
    那个事件循环**里停掉。所以顺序是：
    1. 先让旧 TunnelSession 自己 close（停采集、拆 DVT、关隧道、停循环）；
    2. 若库里还挂着句柄，再用一次性隔离循环补最后一刀。
    """
    stale = _live_session()
    if stale is not None and stale.udid == udid:
        logger.warning("发现同一台设备的旧会话，先拆掉: %s", udid)
        with contextlib_suppress():
            stale.close()
        _clear_live_session(stale)

    handle = _active_tunnel_handle()
    if handle is None:
        return
    if getattr(handle, "serial", None) not in (None, udid):
        return
    logger.warning("发现同一台设备的残留隧道，自动回收: %s", udid)

    async def _release() -> None:
        with contextlib_suppress():
            await handle.aclose()
        with contextlib_suppress():
            temp = _active_tunnel_handle()
            if temp is not None and temp is not handle:
                await temp.aclose()

    # PyTCP 的 worker 绑在创建它们的事件循环上，必须在**那个循环**里 stop 才会
    # 真正 done()。所以能拿到旧循环时，优先在原循环里收。
    owner_loop = _loop_owning_tunnel(handle)
    if owner_loop is not None and not owner_loop.is_closed() and owner_loop.is_running():
        with contextlib_suppress():
            future = asyncio.run_coroutine_threadsafe(_release(), owner_loop)
            future.result(timeout=20.0)

    if _userspace_tunnel_released():
        return

    with contextlib_suppress():
        _run_isolated(_release(), timeout=20.0)
    if _userspace_tunnel_released():
        return

    logger.warning("残留隧道所属事件循环已关闭，清理 PyTCP 栈与库单例: %s", udid)
    _clear_dead_stack()
    _reset_tunnel_globals()
    if not _userspace_tunnel_released():
        raise RuntimeError(
            "上一次 iOS 隧道是在已经关闭的事件循环里开的，PyTCP 的工作线程无法安全回收。"
            "请重启引擎（或重新插拔 iPhone）后再连接。"
        )


def _loop_owning_tunnel(handle: Any) -> Any:
    """找到创建这条隧道的事件循环（PyTCP worker 必须在它上面 stop）。"""
    for session in (_live_session(),):
        if session is not None and getattr(session, "_tunnel", None) is handle:
            loop = getattr(session, "_loop", None)
            if loop is not None and not loop.is_closed():
                return loop
    return None


def _claim_tunnel_slot(udid: str, name: str) -> None:
    """占额度：被别的设备占着就报「先断开哪一台」。

    额度空着但库里的隧道还活着（上一次没关干净）也要在这里说清楚：同一台设备的
    残留交给 `TunnelSession.start()` 接管，别的设备/没有句柄的残留只能让人先处理。
    """
    global _TUNNEL_SLOT
    with _TUNNEL_SLOT_LOCK:
        owner = _TUNNEL_SLOT
        if owner is not None and owner[0] != udid:
            raise RuntimeError(f"一次只能连一台 iPhone：先断开「{owner[1]}」再连这台")
        if _userspace_tunnel_active():
            stale = _live_session()
            handover = stale is not None and stale.udid == udid
            if not handover:
                # 是不是**同一台设备**的残留？是就再给一次回收机会，不打断用户
                handle = _active_tunnel_handle()
                same_device = handle is not None and getattr(handle, "serial", None) in (None, udid)
                if same_device:
                    _force_release_stale_tunnel(udid)
                    handover = True
            if not handover and not _wait_userspace_released(1.5):
                raise RuntimeError(_stale_tunnel_message(owner[1] if owner else ""))
        _TUNNEL_SLOT = (udid, name)


def _release_tunnel_slot(udid: str) -> None:
    global _TUNNEL_SLOT
    with _TUNNEL_SLOT_LOCK:
        if _TUNNEL_SLOT is not None and _TUNNEL_SLOT[0] == udid:
            _TUNNEL_SLOT = None


# 断开时把隧道"停放"在这里，而不是拆掉：手机的开发隧道（CoreDeviceProxy）一旦关掉，
# 过一阵再向手机要一条常常被系统直接拒绝（`Number: 3`），只有重启手机才恢复；
# 已经建好的隧道却能稳定用很久。所以同一台设备再连接时直接复用这一条。
# 引擎退出时 `shutdown_tunnels()` 会把停放的隧道一起关掉，不会把手机占死。
_PARKED: TunnelSession | None = None
_PARK_LOCK = threading.Lock()


def _park_session(session: TunnelSession) -> bool:
    """把还健康的会话停放起来（暂停截图，隧道保留）。不健康就返回 False，由调用方真拆。"""
    global _PARKED
    if not getattr(session, "tunnel_alive", False):
        return False
    with _PARK_LOCK:
        previous, _PARKED = _PARKED, session
    if previous is not None and previous is not session:
        _drop_session(previous)
    session.pause()
    return True


def _drop_session(session: TunnelSession) -> None:
    with contextlib_suppress():
        session.close()
    _release_tunnel_slot(session.udid)


def _take_parked(udid: str) -> TunnelSession | None:
    """取走这台设备停放的会话；别的设备停放的会话在这里真正拆掉，把额度让出来。"""
    global _PARKED
    with _PARK_LOCK:
        parked, _PARKED = _PARKED, None
    if parked is None:
        return None
    if parked.udid != udid or not getattr(parked, "tunnel_alive", False):
        _drop_session(parked)
        return None
    return parked


# 每次连接都向手机要一条全新的隧道，断开（点 X / 切换 / 引擎退出）都把它彻底关掉。
# 不再"停放"隧道：停放的隧道在引擎被杀/重启时来不及关，手机那边的 CoreDeviceProxy
# 就一直被占着，之后任何新连接都会被拒（`ConnectionTerminatedError` / `Number: 3`）。
# 刚关掉的隧道手机要一小会儿才释放，所以新连接前先等这么久。
PHONE_SETTLE_SECONDS = 1.5
#: 被手机拒绝时的重试次数与间隔（手机还没释放上一条隧道的常见症状）
CONNECT_ATTEMPTS = 3
CONNECT_RETRY_SECONDS = 2.0
_LAST_CLOSED_AT: dict[str, float] = {}
_LAST_CLOSED_LOCK = threading.Lock()


def _note_tunnel_closed(udid: str) -> None:
    with _LAST_CLOSED_LOCK:
        _LAST_CLOSED_AT[udid] = time.monotonic()


def _wait_phone_settle(udid: str) -> None:
    """距离上一次关闭不足 `PHONE_SETTLE_SECONDS` 就补足，让手机先把旧隧道放掉。"""
    with _LAST_CLOSED_LOCK:
        closed_at = _LAST_CLOSED_AT.get(udid)
    if closed_at is None:
        return
    remaining = PHONE_SETTLE_SECONDS - (time.monotonic() - closed_at)
    if remaining > 0:
        time.sleep(remaining)


def shutdown_tunnels() -> None:
    """引擎退出时兜底：把在用的和停放的隧道全部干净关掉（幂等）。"""
    global _PARKED
    with _PARK_LOCK:
        parked, _PARKED = _PARKED, None
    if parked is not None:
        with contextlib_suppress():
            parked.close()
        _release_tunnel_slot(parked.udid)
        _note_tunnel_closed(parked.udid)
    stale = _live_session()
    if stale is not None:
        with contextlib_suppress():
            stale.close()
        _release_tunnel_slot(stale.udid)
        _note_tunnel_closed(stale.udid)
    handle = _active_tunnel_handle()
    if handle is not None:
        _force_release_stale_tunnel(getattr(handle, "serial", None) or "")


_SCREEN_SIZE_CACHE: dict[str, Size] = {}


def screen_size(udid: str) -> Size | None:
    """读 iOS 屏幕的**像素**分辨率（lockdown 的 `com.apple.mobile.iTunes` 域）。

    为什么在发现阶段读：iOS 的分辨率本来只有连上之后才从采集管道里知道（DVT 画布尺寸），
    而"这台是什么屏"是挑设备时就要看的信息 —— 用户反馈"iOS 设备没有看到设备分辨率"。
    `ScreenWidth / ScreenHeight` 就是像素（iPhone 13 Pro → 1170×2532），
    和 Android 的 `wm size` 是同一层含义。

    读一次要开一条 lockdown 会话（~0.5s），所以只缓存**成功**的结果；
    没配对 / 没信任 / 隧道被占 / 读不到 —— 一律返回 None（列表照常出现，那一格显示 `—`），
    绝不因为拿不到分辨率就让设备从列表里消失。
    """
    cached = _SCREEN_SIZE_CACHE.get(udid)
    if cached is not None:
        return cached
    try:
        size: Size | None = _run_isolated(_read_screen_size(udid), timeout=20.0)
    except Exception as exc:  # 任何失败都只是"拿不到"：发现流程不能因为它挂掉
        logger.debug("读取 iOS 屏幕尺寸失败 %s: %s", udid, exc)
        return None
    if size is not None:
        _SCREEN_SIZE_CACHE[udid] = size
    return size


def discover() -> list[DeviceInfo]:
    """给 device.list 用的发现函数（实现在 `ios_catalog.discover`）。

    保留本模块入口并按**当前**模块全局传参：`tests/test_ios_device.py` 会
    monkeypatch `ios.list_devices` / `ios.screen_size` 后再调 `ios.discover()`。
    """
    return _catalog_discover(list_devices_fn=list_devices, screen_size_fn=screen_size)


#: `connect()` 等触控通道的最长秒数（壳的 `device.connect` 上限是 45 秒，要留足画面的时间）
HID_READY_WAIT = 12.0


@register
class IosController(Controller):
    """``iOS:///?udid=…``，≥17.4。DVT 截图 + 同隧道 HID；不切 USB 配置。"""

    scheme = "iOS"
    kind = "ios"
    description = "iPhone / iPad（DVT 采集 + pymobiledevice3 HID，仅 17.4+）"

    def __init__(
        self,
        device_id: str = "",
        udid: str = "",
        fps: float = 8.0,
        quicktime: bool = False,
        **options: Any,
    ) -> None:
        super().__init__(device_id or f"{KIND_IOS}:{udid}", **options)
        self.udid = udid
        self._display_name = ""
        self._orientation: int = ORIENT_PORTRAIT
        self._orientation_at: float = 0.0
        self._orientation_service: Any = None
        self._orientation_lockdown: Any = None
        self._last_aspect: str = ""
        self._orientation_querying = False
        self._orientation_warned = False
        self._recovering = False
        self.channel = "dvt"
        self.link_note = ""
        self.usb_report = ""
        self._session: TunnelSession | None = None
        self._hid: HidBridge | None = None
        self._last_frame: np.ndarray | None = None
        self._oriented_size: Size | None = None
        self._frame_seq = 0
        self._fps = fps
        # QuickTime（设备直推 H.264）优先；失败自动降到 DVT 截图，并把原因留给界面
        #: 是否尝试 QuickTime 码流（默认关：依赖私有 USB 配置，失败会拉低 usbmux）
        self._qt_enabled = bool(quicktime)
        self._qt: QuickTimeCapture | None = None
        #: QT 配置下把 0xFE 接口包装成本地 usbmuxd，保住控制通道
        self._mux: MuxBridge | None = None
        self._qt_degraded: str = ""
        self._qt_attempted = False
        #: 触摸可能"发送成功但不生效"时的说明（界面要能看见，不能假装正常）
        self.touch_gate_note: str = ""
        self._version: str = ""

    @property
    def display_name(self) -> str:
        return self._display_name

    # ---------- 连接 ----------

    def connect(self) -> None:
        self._recover_from_quicktime_config()
        # 从 QT 配置切回来后，usbmux 需要一点时间重新挂上设备
        device = None
        deadline = time.monotonic() + 15.0
        while time.monotonic() < deadline:
            wanted = normalize_udid(self.udid)
            device = next((item for item in list_devices() if normalize_udid(item.udid) == wanted), None)
            if device is not None:
                break
            time.sleep(0.5)
        if device is None:
            raise RuntimeError(
                f"找不到 iOS 设备: {self.udid}（`pymobiledevice3 usbmux list` 里没有）。"
                "常见原因：线只能充电、手机锁着、没点『信任此电脑』，"
                "或者设备被切到了没有数据通路的 USB 配置（跑 `python -m gamepilot.devices.ios_usb` 看一眼）"
            )
        if version_known(device.version) and not device.supported():
            raise RuntimeError(
                f"这台设备是 iOS {device.version}，只支持 {IOS_MIN_VERSION[0]}.{IOS_MIN_VERSION[1]}+"
                "（低版本没有用户态 RSD 隧道）"
            )
        if not version_known(device.version):
            # 读不到版本不等于版本低：继续连，真不行会在建隧道那一步给出准确原因。
            logger.warning("没有读到 iOS 版本（%s），按支持版本继续尝试连接", self.udid)
        self._version = device.version or ""
        self._display_name = f"{device.name} (iOS {device.version})" if device.version else device.name

        # 同一台设备上一次断开时停放的隧道优先复用；没有再建新的。
        parked = _take_parked(self.udid)
        if parked is None:
            _force_release_stale_tunnel(self.udid)
            # 先占进程级额度，再碰隧道：第二台在这里就被挡下（不会走到隧道那一步）
            _claim_tunnel_slot(self.udid, self._display_name)
        try:
            self._report_usb_config()
            if parked is not None and parked.resume():
                logger.info("复用已建好的 iOS 隧道（不重新向手机要隧道）: %s", self.udid)
                session = parked
                self._session = session
            else:
                if parked is not None:
                    logger.warning("停放的 iOS 隧道恢复不了，改为重新建立: %s", self.udid)
                    with contextlib_suppress():
                        parked.close()
                    _claim_tunnel_slot(self.udid, self._display_name)
                session = self._open_fresh_session()
            self.channel = "dvt"
            self.link_note = f"DVT 采集（{session.size[0]}x{session.size[1]}）"
            if self.usb_report:
                self.link_note += f" · {self.usb_report}"

            # 触控通道放后台连：它可能要挂载开发者镜像（慢，甚至卡住），
            # 不能拖着画面一起超时；连不上时只是没有触控，截图照常。
            self._start_hid_connect(session)
            # 注意：这里**不要**去探测 startmediastream。那条调用会占用设备的媒体会话，
            # 反而把触控/截图这条本来能用的链路搅乱。
            # 所以只在显式开启时才试；默认保住截图 + 触控这条能用链路。
            if self._qt_enabled:
                self._try_quicktime()
            try:  # 首次必须拿到方向（横屏下第一次触摸就要对），这里同步等一小会儿
                self._orientation = self._session.run(self._aquery_orientation(), timeout=6)
                logger.info("iOS 界面方向: %s", ORIENTATION_NAMES.get(self._orientation, self._orientation))
            except Exception as exc:
                logger.warning("首次查界面方向失败（按竖屏处理）: %s", exc)
            self._connected = True
        except BaseException:
            # 半连接也要收干净：额度只有一个，漏一次这台就再也连不上了
            self.close()
            raise

    def _open_fresh_session(self) -> TunnelSession:
        """向手机要一条**全新**的隧道。被拒（旧隧道还没释放/刚解锁）时干净地重来，最多 `CONNECT_ATTEMPTS` 次。

        每一次尝试都是新的 `TunnelSession`；失败的那条在 `start()` 里已经整条收掉（隧道、事件循环、
        进程级单例），不会把半开连接带进下一次。
        """
        for attempt in range(1, CONNECT_ATTEMPTS + 1):
            _wait_phone_settle(self.udid)
            session = TunnelSession(self.udid, fps=self._fps, name=self._display_name)
            # **先挂上**再 start：start 半路失败（没出帧/超时）时 close() 才能把它收干净。
            self._session = session
            try:
                session.start()
                return session
            except RuntimeError as exc:
                with contextlib_suppress():
                    session.close()  # 幂等：真实 start() 已经收过一次，兜底再来一次
                self._session = None
                _note_tunnel_closed(self.udid)
                if not is_phone_rejection(exc) or attempt == CONNECT_ATTEMPTS:
                    raise
                logger.warning(
                    "iOS 隧道被手机拒绝（第 %d/%d 次），%gs 后用全新连接重试",
                    attempt,
                    CONNECT_ATTEMPTS,
                    CONNECT_RETRY_SECONDS,
                )
                time.sleep(CONNECT_RETRY_SECONDS)
        raise RuntimeError("iOS 隧道建立失败")  # pragma: no cover - 循环里必定 return/raise

    def _start_hid_connect(self, session: TunnelSession) -> None:
        """连接触控（HID）：正常几秒内连上；卡住（比如在挂载开发者镜像）就放到后台继续。

        结果只在这条隧道还是当前会话时才生效。最多等 `HID_READY_WAIT` 秒，
        既不让界面一出画面就撞上「控制通道未就绪」，也不让卡住的 HID 拖着画面超时。
        """
        ready = threading.Event()

        def work() -> None:
            try:
                bridge = HidBridge(self.udid)
                bridge.attach(session)
                try:
                    bridge.connect()
                except Exception as exc:
                    logger.warning("iOS 触控通道未连上（截图不受影响）: %s", exc)
                    if self._session is session:
                        self.touch_gate_note = f"触控未连上：{exc}"
                    return
                if self._session is not session:
                    with contextlib_suppress():
                        bridge.close()
                    return
                self._hid = bridge
                self.touch_gate_note = ""
            finally:
                ready.set()

        threading.Thread(target=work, name="ios-hid-connect", daemon=True).start()
        ready.wait(HID_READY_WAIT)

    async def _aquery_orientation(self) -> int:
        """（会话循环里执行）查当前界面方向。"""
        if self._orientation_service is None:
            from pymobiledevice3.lockdown import create_using_usbmux
            from pymobiledevice3.services.springboard import SpringBoardServicesService

            lockdown = await create_using_usbmux(serial=self.udid)
            service = SpringBoardServicesService(lockdown=lockdown)
            await service.connect()
            self._orientation_lockdown = lockdown
            self._orientation_service = service
            logger.info("iOS 界面方向查询就绪")
        return int(await self._orientation_service.get_interface_orientation())

    def _refresh_orientation(self, force: bool = False) -> None:
        """刷新缓存的界面方向：每秒最多查一次；画面比例一变（旋转）立刻查。

        iOS 的 HID digitizer 是**硬件竖屏坐标系**，界面转横屏后必须做变换，
        所以要不断知道"现在是哪个方向"。查询失败时保留上次的值，并由
        `effective_orientation` 按画面比例兜底。
        """
        now = time.time()
        if not force and now - self._orientation_at < 1.0:
            return
        self._orientation_at = now
        if self._session is None:
            return
        try:
            previous = self._orientation
            self._orientation = self._session.run(self._aquery_orientation(), timeout=8)
            self._orientation_warned = False
            if self._orientation != previous:
                logger.info(
                    "iOS 界面方向: %s（触摸坐标会做对应旋转）",
                    ORIENTATION_NAMES.get(self._orientation, self._orientation),
                )
        except Exception as exc:
            # 只警告一次：横屏触摸会由 effective_orientation 按画面比例兜底，
            # 但方向码要是猜的（Home 在左 vs 右），点起来会差 90°，得让人看见。
            if not self._orientation_warned:
                self._orientation_warned = True
                logger.warning(
                    "查界面方向失败（沿用 %s，横屏按画面比例兜底）: %s",
                    ORIENTATION_NAMES.get(self._orientation, self._orientation),
                    exc,
                )

    @property
    def orientation(self) -> int:
        return self._orientation

    def _report_usb_config(self) -> None:
        """只测绘、不擅自切换：切错配置会让设备从 usbmux 上消失。"""
        try:
            devices = ios_usb.survey()
        except Exception as exc:  # 测绘失败不影响连接
            logger.debug("USB 配置测绘失败: %s", exc)
            return
        if not devices:
            self.usb_report = "libusb0 未枚举到设备（不影响截图/触控）"
            return
        if len(devices) > 1:
            # 测绘结果里没有 udid，插了多台 Apple 设备时分不清哪条是这台：
            # 以前直接取第一条，状态栏会显示成"第一台 iPhone"的 USB 配置。
            self.usb_report = f"USB 层有 {len(devices)} 台 Apple 设备（未逐台核对配置）"
            return
        device = devices[0]
        current = next((item for item in device.configurations if item.value == device.current), None)
        self.usb_report = f"USB 配置 {device.current}（{current.paths if current else '?'} 条通路）"

    # ---------- 采集 ----------

    @property
    def resolution(self) -> Size:
        if self._oriented_size:
            return self._oriented_size
        if self._session is not None and self._session.size != (0, 0):
            return self._session.size
        return (0, 0)

    def _present_frame(self, frame: np.ndarray) -> np.ndarray:
        """按界面方向转正，并让 resolution 跟着转后的画面走。"""
        orientation = effective_orientation(self._orientation, frame.shape[1], frame.shape[0])
        oriented = orient_screenshot(frame, orientation)
        self._oriented_size = (int(oriented.shape[1]), int(oriented.shape[0]))
        return oriented

    @property
    def link_fps(self) -> float:
        qt = self._qt
        if qt is not None and qt.alive:
            return float(qt.fps)
        session = self._session
        if session is None:
            return 0.0
        if session.fps_actual:
            return float(session.fps_actual)
        # 采样窗口（2s）还没满时，用最近两帧的**到达间隔**估计。
        # 不能用 screenshot() 的耗时：它是取缓存帧，会算出几百 fps 的假数字。
        last = session._last_arrival_at
        prev = session._prev_arrival_at
        if last > 0 and prev > 0 and last > prev:
            return round(min(60.0, 1.0 / (last - prev)), 1)
        return 0.0

    def _recover_from_quicktime_config(self) -> None:
        """设备若还停在 QT 隐藏配置（上一次没收到尾），先把它放回普通配置。

        不这么做的话，`usbmux` 里根本看不到设备，连接会以"找不到设备"失败 ——
        而真正的原因是上一次 QuickTime 会话没清理干净。
        """
        try:
            from . import ios_qt

            device = ios_qt.open_apple_device(self.udid)
            if device is None:
                return
            found = ios_qt.find_quicktime_interface(device)
            if found is None:
                return
            logger.warning("设备仍在 QuickTime 配置（%s），先恢复普通配置", found[0])
            ios_qt.request_quicktime_config(False)
            # 句柄必须释放：否则 libusb0 还占着设备，Apple 服务重挂不上，
            # 紧接着的 list_devices() 就会看到空列表。
            with contextlib_suppress():
                import usb.util

                usb.util.dispose_resources(device)
            deadline = time.monotonic() + 15.0
            while time.monotonic() < deadline:
                probe = ios_qt.open_apple_device(self.udid)
                if probe is not None and ios_qt.find_quicktime_interface(probe) is None:
                    with contextlib_suppress():
                        import usb.util

                        usb.util.dispose_resources(probe)
                    logger.info("已恢复普通配置")
                    return
                time.sleep(0.5)
            logger.warning("恢复普通配置超时，设备可能仍需重新插拔")
        except Exception as exc:
            logger.debug("检查 QT 配置状态失败: %s", exc)

    # ---------- QuickTime（设备直推 H.264） ----------

    def _try_quicktime(self) -> None:
        """尝试切到 QuickTime 码流；失败就留在 DVT 截图，并把原因写进 link_note。

        为什么值得试：DVT 是「每次让手机合成一整张 PNG」（实测单帧 562ms / 5.4MB，
        约 1.3fps）；QuickTime 是设备持续推 H.264，主机只解码。

        关键约束：解锁 QT 配置会让设备**重新枚举并离开 usbmux**，所以这条路上
        原来的 RSD 隧道和 HID 一定失效。要么整条重建，要么彻底回滚到截图通道，
        不能留下半死状态。
        """
        if self._qt_attempted and self._qt is not None:
            return
        self._qt_attempted = True
        previous_note = self.link_note
        session = self._session
        size = session.size if session is not None else (0, 0)

        # 顺序很关键：
        #   1) QuickTimeCapture.start() 负责解锁 QT 配置并 claim 0x2A；
        #   2) 配置切过去之后 Apple 的 usbmux 就不管这台设备了，
        #      立刻用 0xFE 自建 usbmuxd，把 RSD/HID 接回来。
        # 反过来先起 mux 桥会因为还没进 QT 配置而拿不到 0xFE 接口。
        capture = QuickTimeCapture(
            self.udid,
            display_size=(float(size[0] or 1206), float(size[1] or 2622)),
        )
        try:
            capture.start(timeout=20.0)
        except Exception as exc:
            with contextlib_suppress():
                capture.close()
            self._qt_degraded = str(exc)
            self.channel = "dvt"
            logger.warning("QuickTime 不可用，继续用 DVT 截图: %s", exc)
            self._restore_after_quicktime(previous_note, exc)
            return

        self._qt = capture
        # QT 配置已经生效，现在接管 0xFE 保住控制
        try:
            self._mux = MuxBridge(self.udid)
            self._mux.start(timeout=15.0)
            logger.info("mux 桥就绪: %s", self._mux.address)
        except Exception as exc:
            logger.warning("mux 桥启动失败（控制会断）: %s", exc)
            with contextlib_suppress():
                if self._mux is not None:
                    self._mux.stop()
            self._mux = None
        rebuilt = self._restore_after_quicktime(previous_note, None)
        self.channel = "quicktime"
        self.link_note = f"QuickTime 码流（{capture.width}x{capture.height}）"
        if self.usb_report:
            self.link_note += f" · {self.usb_report}"
        if not rebuilt:
            logger.warning("QuickTime 已出画面，但触控通道没能重建")
        logger.info("iOS 已切到 QuickTime 采集: %sx%s", capture.width, capture.height)

    def _restore_after_quicktime(self, previous_note: str, error: Exception | None) -> bool:
        """QT 切换后重建 RSD 隧道 + HID；返回触控是否可用。"""
        old_hid = self._hid
        self._hid = None
        if old_hid is not None:
            with contextlib_suppress():
                old_hid.close()
        old_session = self._session
        self._session = None
        if old_session is not None:
            with contextlib_suppress():
                old_session.close()

        session: TunnelSession | None = None
        deadline = time.monotonic() + 30.0
        while time.monotonic() < deadline:
            probe = TunnelSession(self.udid, fps=self._fps, name=self._display_name)
            try:
                probe.start(timeout=20.0)
            except Exception as exc:
                with contextlib_suppress():
                    probe.close()
                logger.debug("QuickTime 切换后重建隧道未成功: %s", exc)
                time.sleep(2.0)
                continue
            session = probe
            break

        if session is None:
            self.channel = "dvt"
            self.link_note = f"截图通道中断（QuickTime 切换后无法恢复）：{error or '隧道未就绪'}"
            self._qt_degraded = str(error or "QuickTime 切换后隧道无法恢复")
            logger.error("QuickTime 切换后无法恢复隧道，请重新插拔设备")
            return False

        self._session = session
        self._oriented_size = None
        bridge = HidBridge(self.udid)
        bridge.attach(session)
        ok = True
        try:
            bridge.connect()
        except Exception as exc:
            ok = False
            logger.warning("QuickTime 切换后 HID 重建失败: %s", exc)
        self._hid = bridge if ok else None

        if error is None:
            self.link_note = previous_note
        else:
            self.channel = "dvt"
            self.link_note = f"截图兜底（{session.size[0]}x{session.size[1]}，约 1fps / 单帧约 0.6s）：{error}"
            if not ok:
                self.link_note += " · 触控通道未恢复，请重新插拔"
        return ok

    def _stalled(self, seconds: float = 6.0) -> bool:
        session = self._session
        return session is not None and time.time() - session.last_frame_at > seconds

    def reconnect(self) -> None:
        """整套重连：隧道 + DVT 采集 + HID（隧道级故障时才需要）。"""
        logger.warning("iOS 采集卡住，整套重连: %s", self.udid)
        if self._hid is not None:
            self._hid.close()
            self._hid = None
        if self._session is not None:
            self._session.close()
            self._session = None
        session = TunnelSession(self.udid, fps=self._fps, name=self._display_name)
        # 和 connect() 一样：先挂上再 start，失败时这里能收干净（否则重连失败又漏一条隧道）
        self._session = session
        try:
            session.start()
            bridge = HidBridge(self.udid)
            bridge.attach(session)
            bridge.connect()
        except BaseException:
            with contextlib_suppress():
                session.close()
            self._session = None
            self._hid = None
            raise
        self._hid = bridge
        self.link_note = f"DVT 采集（{session.size[0]}x{session.size[1]}，已重连）"
        self._qt_attempted = False
        self._try_quicktime()

    def screenshot(self) -> np.ndarray:
        qt = self._qt
        if qt is not None and qt.alive:
            frame = qt.latest_frame(timeout=0.05)
            if frame is not None:
                presented = self._present_frame(frame)
                self._last_frame = presented
                self._frame_seq = qt.frame_id
                return presented
            # 码流停了：立刻降回截图，别让界面停在最后一帧上装死
            logger.warning("QuickTime 画面中断，降级到 DVT 截图")
            self._qt_degraded = "QuickTime 画面中断"
            qt.close()
            self._qt = None
            self.channel = "dvt"
            if self._session is not None:
                self.link_note = f"截图兜底（已从码流降级）：{self._qt_degraded}"
        if self._session is None:
            raise RuntimeError("iOS 采集未启动")
        size = self._session.size
        aspect = "landscape" if size[0] > size[1] else "portrait"
        # DVT 常常不改像素宽高，不能只在「画面变横」时才问方向。
        self._refresh_orientation(force=aspect != self._last_aspect)
        self._last_aspect = aspect
        if self._stalled():
            # 卡住超过 6 秒：先重建 DVT，再不行就整套重连
            self._session.run(self._session._reopen_dvt())
            if self._stalled():
                self.reconnect()
        frame = self._session.latest_frame(timeout=0.0)
        if frame is None:
            frame = self._session.latest_frame(timeout=1.5)
        if frame is not None:
            presented = self._present_frame(frame)
            self._last_frame = presented
            self._frame_seq = self._session.frame_id
            return presented
        if self._last_frame is not None:
            return self._last_frame
        raise RuntimeError(f"iOS 采集没有画面: {self._session.error or '未知原因'}")

    def to_dict(self) -> dict[str, Any]:
        data = super().to_dict()
        data.update(
            {
                "channel": self.channel,
                "linkNote": self.link_note,
                "qtDegraded": self._qt_degraded or None,
                "touchGate": self.touch_gate_note or None,
                "linkFps": round(self.link_fps, 1),
                "udid": self.udid,
                "usb": self.usb_report,
                # 当前界面方向（横屏错位排查用）
                "orientation": self._orientation,
                "orientationName": ORIENTATION_NAMES.get(self._orientation, str(self._orientation)),
            }
        )
        return data

    # ---------- 控制 ----------

    def _hid_or_raise(self) -> HidBridge:
        if self._hid is None or not self._hid.connected:
            raise RuntimeError("iOS 控制通道未就绪")
        return self._hid

    def _with_hid(self, action: str, call: Any) -> Any:
        """执行一次 HID 操作。

        断线时返回错误并在后台重连，不在 RPC 里同步重连以免超时。
        RemoteXPC 被系统回收时，pymobiledevice3 抛的是 NotConnectedError
        （"RemoteXPCConnection is not open"），它不是 OSError，必须显式接住，
        否则界面会直接冒出裸英文异常，而且不会触发后台重连。
        """
        from pymobiledevice3.exceptions import ConnectionTerminatedError, NotConnectedError

        try:
            return call(self._hid_or_raise())
        except (
            BrokenPipeError,
            ConnectionError,
            ConnectionResetError,
            OSError,
            NotConnectedError,
            ConnectionTerminatedError,
        ) as exc:
            logger.warning("iOS 控制通道断了（%s: %s），已安排后台重连", action, exc)
            self._schedule_recovery()
            raise RuntimeError("iOS 控制通道断了（隧道被系统回收）。已在后台自动重连，1~2 秒后再点一次即可") from exc

    def _schedule_recovery(self) -> None:
        """后台重连：同一个时刻只允许一次。"""
        if self._recovering:
            return
        self._recovering = True

        def worker() -> None:
            try:
                self._recover_hid()
            except Exception as exc:
                logger.warning("后台重连失败: %s", exc)
            finally:
                self._recovering = False

        threading.Thread(target=worker, name="ios-hid-recover", daemon=True).start()

    def _recover_hid(self) -> None:
        """优先只重开 HID 服务（便宜），隧道死了才整套重连。"""
        session = self._session
        bridge = self._hid
        try:
            if bridge is None:
                raise RuntimeError("没有 HID")
            bridge.attach(session) if session is not None else None
            bridge.reconnect()
        except Exception as exc:
            logger.warning("只重开 HID 失败（%s），改整套重连", exc)
            self.reconnect()

    def touch(self, phase: str, x: float, y: float) -> None:
        if phase not in ("down", "move", "up"):
            raise ValueError(f"phase 必须是 down/move/up，收到: {phase}")
        self._refresh_orientation()
        raw = self._session.size if self._session is not None else None
        dx, dy = to_digitizer(x, y, self._orientation, raw)
        point = (round(dx * DIGITIZER_MAX), round(dy * DIGITIZER_MAX))
        if phase == "down":
            logger.info(
                "iOS 触摸: 画面(%.3f,%.3f) 原始截图=%s 方向码=%s 画面=%s → HID(%.3f,%.3f)",
                x,
                y,
                raw,
                self._orientation,
                self.resolution,
                dx,
                dy,
            )
        self._with_hid("touch", lambda hid: hid.touch(phase, *point))

    def press(self, name: str) -> None:
        if name not in SUPPORTED_KEYS and name not in NAMED_BUTTONS:
            raise ValueError(f"不支持的按键: {name}")
        self._with_hid("press", lambda hid: hid.press(name))

    def text(self, value: str) -> None:
        self._with_hid("text", lambda hid: hid.text(value))

    def close(self) -> None:
        if self._mux is not None:
            with contextlib_suppress():
                self._mux.stop()
            self._mux = None
        if self._qt is not None:
            with contextlib_suppress():
                self._qt.close()
            self._qt = None
        if self._hid is not None:
            self._hid.close()
            self._hid = None
        parked = False
        if self._session is not None:
            # 只有已经连成功、没走 QuickTime（它改了 USB 配置）的会话才停放
            if self._connected and self._qt is None:
                parked = _park_session(self._session)
            if not parked:
                self._session.close()
                _note_tunnel_closed(self.udid)
            self._session = None
        if not parked:
            _release_tunnel_slot(self.udid)
        super().close()
