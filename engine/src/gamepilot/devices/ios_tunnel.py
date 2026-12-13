"""iOS 用户态 RSD 隧道 + DVT 截图（`TunnelSession`）与隧道级清理工具。

从 `ios.py` 拆出（行为零变化）：
- `TunnelSession`：建隧道 → DVT 截图循环 → 失败重连 DVT → 关闭时按库的实际状态回收；
- 库级状态工具：`_active_tunnel_handle` / `_userspace_tunnel_released` /
  `_reset_tunnel_globals` / `_clear_dead_stack`（PyTCP 栈清理）；
- **进程级额度与 `_TUNNEL_SLOT` 状态仍留在 `ios.py`**：测试会直接改写
  `ios._TUNNEL_SLOT`、monkeypatch `ios._userspace_tunnel_active`，状态和读写它的函数
  必须同属 `ios` 模块命名空间。这里通过 `_router()` 延迟 import 取**当前**绑定。

非 macOS / 无 pymobiledevice3 时 import 是安全的：所有库调用都在函数体内惰性 import。
"""

from __future__ import annotations

import asyncio
import contextlib
import logging
import sys
import threading
import time
from typing import Any

import numpy as np

from .base import Size

logger = logging.getLogger("gamepilot.devices.ios_tunnel")


def contextlib_suppress() -> Any:
    """吞掉清理阶段的任何异常（含 CancelledError）。

    这里不能用 ``suppress(Exception)``：协程被 cancel 时抛的是 ``BaseException``
    的 ``CancelledError``，一旦漏出去，后面的 ``aclose()`` 就不会执行 —— 表现就是
    "额度已还、库里的隧道还挂着"，下一次连接直接失败。
    """
    import contextlib

    return contextlib.suppress(BaseException)


async def asyncio_sleep(seconds: float) -> None:
    import asyncio

    await asyncio.sleep(seconds)


def _active_tunnel_handle() -> Any:
    """pymobiledevice3 眼里那条活着的隧道句柄（没导入过模块就说明不可能有）。"""
    module = sys.modules.get("pymobiledevice3.remote.userspace_tunnel")
    if module is None:
        return None
    return getattr(module, "_active_tunnel", None)


def _userspace_tunnel_released() -> bool:
    """库级句柄确实没了，且 PyTCP 没有还挂着的接口。"""
    if _active_tunnel_handle() is not None:
        return False
    try:
        from pmd_pytcp import stack as pytcp_stack
    except Exception:
        return True
    return len(pytcp_stack.interfaces) == 0


def _reset_tunnel_globals() -> None:
    """清掉库里的隧道单例标记，让下一次 aopen 能重新建栈。

    仅在**回收不了**的死隧道上使用（隧道是在已经关掉的事件循环里开的）。
    """
    module = sys.modules.get("pymobiledevice3.remote.userspace_tunnel")
    if module is not None:
        # 模块属性在 mypy 里没声明，用 getattr 取到模块对象再赋值可以同时满足
        # ruff（禁止 setattr 常量名）和 mypy（禁止未知属性）。
        with contextlib_suppress():
            vars(module)["_active_tunnel"] = None
        with contextlib_suppress():
            vars(module)["USERSPACE_ACTIVE"] = False
    with contextlib_suppress():
        from pymobiledevice3.remote import tunnel_service

        tunnel_service.USE_USERSPACE_TUNNEL = False


def _clear_dead_stack() -> None:
    """把死循环里留下的 PyTCP 子系统收干净，允许重新建栈。

    PyTCP 的 ARP/ND worker 是绑在**创建它们的事件循环**上的 Task：循环已经关掉时，
    这些 Task 永远不会变成 ``done()``，于是下一次 ``add_interface`` 会在
    ``subsystem.start()`` 的 double-start 断言上直接炸。这里按接口逐个处理：
    先在新循环里 cancel（cancel 本身不依赖旧循环调度），再清掉接口表与任务引用。
    """

    def _stop_subsystems() -> None:
        try:
            from pmd_pytcp import stack as pytcp_stack
        except Exception:
            return
        for ifindex in list(pytcp_stack.interfaces.keys()):
            handler = pytcp_stack.interfaces[ifindex]
            for name in ("_arp_cache", "_nd_cache", "_arp_rx", "_arp_tx", "_ip6_nd_rx", "_ip6_nd_tx"):
                subsystem = getattr(handler, name, None)
                task = getattr(subsystem, "_task", None) if subsystem is not None else None
                if task is not None and subsystem is not None:
                    with contextlib_suppress():
                        task.cancel()
                    with contextlib_suppress():
                        subsystem._task = None  # 死循环里的 Task 永远不会 done()

    async def _inside_loop() -> None:
        _stop_subsystems()

    with contextlib_suppress():
        _run_isolated(_inside_loop(), timeout=10.0)
    _stop_subsystems()  # 兜底：循环外也能 cancel

    with contextlib_suppress():
        from pmd_pytcp import stack as pytcp_stack

        for ifindex in list(pytcp_stack.interfaces.keys()):
            with contextlib_suppress():
                pytcp_stack.interfaces.pop(ifindex)
        vars(pytcp_stack)["_pmd3_inited"] = False


def _run_isolated(coro: Any, timeout: float = 20.0) -> Any:
    """在自己的线程里跑完一个协程，并彻底关掉事件循环。

    为什么不用 ``asyncio.run``：Windows 的 Proactor 事件循环收尾时偶尔会留下
    未关闭的 socket transport，GC 才报 ``unclosed transport``。发现阶段会反复调用
    这里，泄漏会一路带进 pytest 和长时间运行。独立线程 + 显式 close 能收干净。
    """
    box: dict[str, Any] = {}
    finished = threading.Event()

    def runner() -> None:
        # 显式用 ProactorEventLoop：Windows 上 new_event_loop() 的默认策略
        # 在关闭后偶尔会把 socket transport 留到 GC，触发 unclosed transport。
        loop = asyncio.ProactorEventLoop() if hasattr(asyncio, "ProactorEventLoop") else asyncio.new_event_loop()
        try:
            asyncio.set_event_loop(loop)
            box["value"] = loop.run_until_complete(asyncio.wait_for(coro, timeout=timeout))
        except BaseException as exc:  # 原样交回调用方
            box["error"] = exc
        finally:
            # 关键：transport.close() 是异步的。协程返回后立刻 close() 循环，
            # 关闭回调没机会跑，Windows proactor 就会在 GC 时报
            # "unclosed transport"。先让循环空转一小会儿把它排干。
            with contextlib.suppress(Exception):
                loop.run_until_complete(asyncio.sleep(0.25))
            with contextlib.suppress(Exception):
                loop.run_until_complete(loop.shutdown_asyncgens())
            with contextlib.suppress(Exception):
                loop.run_until_complete(loop.shutdown_default_executor())
            asyncio.set_event_loop(None)
            with contextlib.suppress(Exception):
                loop.close()
            finished.set()

    thread = threading.Thread(target=runner, name="ios-async-once", daemon=True)
    thread.start()
    if not finished.wait(timeout + 5.0):
        raise TimeoutError("iOS 异步任务超时")
    if "error" in box:
        raise box["error"]
    return box.get("value")


#: 手机拒绝开发隧道时 `_friendly_tunnel_error` 给出的文案前缀；重试逻辑靠它认出「被拒」。
PHONE_REJECTED = "iPhone 拒绝了连接"


def is_phone_rejection(exc: BaseException) -> bool:
    return PHONE_REJECTED in str(exc)


def _stale_tunnel_message(name: str = "") -> str:
    owner = f"「{name}」的" if name else "上一次"
    return (
        f"引擎进程里还留着{owner} iOS 用户态隧道没释放（一个进程同时只能有一条）。"
        "先把设备断开、等一两秒再连；还不行就重启引擎"
    )


def _friendly_tunnel_error(exc: BaseException) -> BaseException:
    """库里那条单例异常翻成人话（最后一道兜底：前面的清理都失败时也不能直接糊英文）。"""
    text = str(exc)
    if "ARP Cache.start() called while a worker is still running" in text or "ND Cache.start()" in text:
        logger.warning("PyTCP 栈里还留着上一条隧道的 worker: %s", text)
        return RuntimeError(
            "上一条 iOS 隧道所在的 PyTCP 栈没能停干净（上一次引擎异常退出留下的）。"
            "请重启引擎后再连接；如果仍不行，请重新插拔 iPhone。"
        )
    # 锁屏/未解锁时 usbmux 会拒绝开发者服务：CONNREFUSED(3) 或直接掐断 SSL。
    # 这两种在探测层看起来都像“连不上”，但用户只需要解锁手机。
    if "Number': 3" in text or 'Number": 3' in text or type(exc).__name__ == "ConnectionTerminatedError":
        logger.warning("iOS 连接被设备拒绝（多半是锁屏）: %s: %s", type(exc).__name__, text)
        return RuntimeError(
            f"{PHONE_REJECTED}：手机锁屏/未解锁时开发者服务不可用。"
            "请解锁 iPhone 并保持亮屏，然后点「重试」；刚重启过的话先解锁一次再连。"
        )
    if "userspace tunnel is already active" not in text:
        return exc
    # 原文留在日志里：界面上说人话，排障时还看得到是单例冲突
    logger.warning("pymobiledevice3 用户态隧道单例冲突: %s", exc)
    return RuntimeError(
        "引擎进程里已经有一条 iOS 用户态隧道（一个进程同时只能带一台 iPhone）。"
        "先把现在连着的 iPhone 断开，等一两秒再连这台；如果还报同样的错，重启引擎"
    )


def _router() -> Any:
    """返回 `ios` 模块（隧道额度/全局状态的真正持有者）。

    测试会直接改写 `ios._TUNNEL_SLOT` / `ios._LIVE_SESSION`，并 monkeypatch
    `ios._userspace_tunnel_active` 之类；如果在这里 `from .ios import _set_live_session`，
    拿到的是导入时的旧绑定，也看不到 monkeypatch。所以运行期延迟 import 一次，
    每次都取当前模块对象（这是本拆分里唯一合法的循环依赖点）。"""
    from . import ios

    return ios


class TunnelSession:
    """RSD 隧道 + DVT 截图（单例，一进程一台设备）。不切 USB 配置。"""

    def __init__(self, udid: str, *, fps: float = 8.0, name: str = "") -> None:
        self.udid = udid
        #: "system"（借用 macOS remoted 的隧道）或 "userspace"
        self.transport = ""
        self.name = name
        self.fps = fps
        self.size: Size = (0, 0)
        self.fps_actual = 0.0
        self.frames = 0
        #: 最近两帧的**到达**时间（采集线程写入，不是 screenshot() 的调用时间）
        self._last_arrival_at = 0.0
        self._prev_arrival_at = 0.0
        self.error: str | None = None
        self._loop: Any = None
        self._thread: threading.Thread | None = None
        self._tunnel: Any = None
        self._rsd: Any = None
        self._dvt: Any = None
        self._shot: Any = None
        self._frame: np.ndarray | None = None
        self._encoded: bytes | None = None
        self._frame_id = 0
        self.failures = 0
        self.reconnects = 0
        self.last_frame_at = 0.0
        self._lock = threading.Lock()
        self._event = threading.Event()
        self._stop = threading.Event()
        self._task: Any = None
        #: 停放中：隧道和 DVT 都留着，只是不再截图（见 `ios._park_session`）
        self._paused = False

    # ---------- 事件循环（pymobiledevice3 全是 async） ----------

    def _ensure_loop(self) -> Any:
        import asyncio

        if self._loop is not None:
            return self._loop
        ready = threading.Event()

        def runner() -> None:
            loop = asyncio.new_event_loop()
            asyncio.set_event_loop(loop)
            self._loop = loop
            ready.set()
            loop.run_forever()

        self._thread = threading.Thread(target=runner, name="ios-tunnel", daemon=True)
        self._thread.start()
        ready.wait(timeout=5)
        return self._loop

    def run(self, coro: Any, timeout: float = 30.0) -> Any:
        import asyncio

        loop = self._ensure_loop()
        return asyncio.run_coroutine_threadsafe(coro, loop).result(timeout=timeout)

    def submit(self, coro: Any) -> None:
        """只丢进事件循环，不等待结果（触摸路径绝不能被这类杂事卡住）。"""
        import asyncio

        loop = self._ensure_loop()
        asyncio.run_coroutine_threadsafe(coro, loop)

    # ---------- 连接 ----------

    def start(self, timeout: float = 25.0) -> None:
        """建隧道 + 等第一帧；**任何失败都把自己收干净**。

        以前这里 `run(...)` 一把梭：超时/没出帧时控制器还没把 session 挂到 `self._session`，
        隧道就漏在 pymobiledevice3 的进程级单例里；下一次连接撞上英文异常
        "a userspace tunnel is already active in this process"。
        """
        with _router()._TUNNEL_TRANSITION_LOCK:
            previous = _router()._set_live_session(self)
            if previous is not None and previous is not self:
                if previous.udid != self.udid:
                    _router()._set_live_session(previous)  # 还没动手，先还原
                    raise RuntimeError(f"一次只能连一台 iPhone：先断开「{previous.name or previous.udid}」再连这台")
                # 同一台设备上一次没收干净：先拆旧的，再开新的
                logger.warning("iOS 隧道重连：先拆掉同一台设备的旧会话 %s", self.udid)
                previous.close()
            if _router()._userspace_tunnel_active() and not _router()._wait_userspace_released(2.0):
                _router()._clear_live_session(self)
                raise RuntimeError(_stale_tunnel_message(previous.name if previous else ""))
            from concurrent.futures import TimeoutError as FutureTimeoutError

            try:
                loop = self._ensure_loop()
                future = asyncio.run_coroutine_threadsafe(self._astart(), loop)
                try:
                    future.result(timeout)
                except FutureTimeoutError as exc:
                    # 超时的协程还在跑：取消并等它退出来，否则半条隧道会留在库的单例里
                    future.cancel()
                    with contextlib_suppress():
                        future.result(5.0)
                    raise RuntimeError(f"iOS 隧道建立超过 {timeout:g}s 没完成（设备锁着？）") from exc
            except BaseException as exc:
                self.close()
                friendly = _friendly_tunnel_error(exc)
                if friendly is exc:
                    raise
                raise friendly from exc

        deadline = time.time() + timeout
        while time.time() < deadline and self._frame is None and not self._stop.is_set():
            time.sleep(0.05)
        if self._frame is None:
            try:
                if self._stop.is_set():
                    raise RuntimeError("iOS 连接已取消")
                raise RuntimeError(f"iOS 采集没有出帧: {self.error or '未知原因'}")
            finally:
                self.close()

    async def _astart(self) -> None:
        from pymobiledevice3.remote.userspace_tunnel import UserspaceRsdTunnel
        from pymobiledevice3.services.dvt.instruments.dvt_provider import DvtProvider
        from pymobiledevice3.services.dvt.instruments.screenshot import Screenshot

        from .ios_native import native_supported, open_native

        # 自己的隧道有完整服务（截图 + HID 触控）；macOS 系统隧道只暴露截图用的 DVT，
        # 没有 HID，所以先用自己的，建不起来再退回系统隧道（至少保住画面）。
        tunnel: Any = None
        rsd: Any = None
        try:
            tunnel = UserspaceRsdTunnel(serial=self.udid)
            rsd = await tunnel.aopen()
            self.transport = "userspace"
        except Exception as exc:
            if not native_supported():
                raise
            logger.info("用户态隧道不可用（%s: %s），尝试系统隧道", type(exc).__name__, exc)
            tunnel = await open_native(self.udid)
            if tunnel is None:
                raise
            rsd = tunnel.rsd
            self.transport = "system"
        logger.info("iOS 隧道来源: %s（%s）", self.transport, self.udid)
        self._tunnel = tunnel
        self._rsd = rsd
        provider = DvtProvider(rsd)
        try:
            self._dvt = await provider.__aenter__()
        except Exception as exc:
            if "No such service: com.apple.instruments.dtservicehub" not in str(exc):
                raise
            from .ios_diagnostics import explain_missing_developer_service

            raise await explain_missing_developer_service(self.udid, exc) from exc
        service = Screenshot(self._dvt)
        await service.connect()
        self._shot = service
        logger.info("iOS 隧道就绪: %s (iOS %s)", self.udid, getattr(rsd, "product_version", "?"))
        self.last_frame_at = time.time()
        self._task = self._loop.create_task(self._loop_shots())

    # ---------- 采集 ----------

    async def _loop_shots(self) -> None:
        import asyncio

        import cv2

        interval = 1.0 / max(1.0, self.fps)
        window_start = time.time()
        window_count = 0
        while not self._stop.is_set():
            if self._paused:
                await asyncio.sleep(0.2)
                window_start = time.time()
                window_count = 0
                continue
            begin = time.time()
            shot = self._shot  # 采集线程可能正被 close()/_reopen_dvt() 拆掉
            if shot is None:
                if self._stop.is_set():
                    break
                await asyncio.sleep(0.2)
                continue
            try:
                raw = await shot.get_screenshot()
                image = cv2.imdecode(np.frombuffer(raw, np.uint8), cv2.IMREAD_COLOR)
                if image is not None:
                    with self._lock:
                        self._frame = image
                        # 原始截图字节也留着：子进程那条路要转发它（不重新编码一次）
                        self._encoded = bytes(raw)
                        self._frame_id += 1
                        self.size = (int(image.shape[1]), int(image.shape[0]))
                    self.last_frame_at = now_arrival = time.time()
                    self._prev_arrival_at = self._last_arrival_at
                    self._last_arrival_at = now_arrival
                    self.failures = 0
                    self._event.set()
                    self.frames += 1
                    window_count += 1
                    elapsed = time.time() - window_start
                    if elapsed >= 2.0:
                        self.fps_actual = window_count / elapsed
                        window_count = 0
                        window_start = time.time()
            except Exception as exc:
                self.error = f"{type(exc).__name__}: {exc}"
                self.failures += 1
                logger.warning("iOS 截图失败(%d): %s", self.failures, self.error)
                # 连续失败说明 DVT 会话废了：重建它（隧道留着，HID 不受影响），别让画面永久冻结
                if self.failures == 3:
                    await self._reopen_dvt()
                await asyncio.sleep(0.5)
            remain = interval - (time.time() - begin)
            if remain > 0:
                await asyncio.sleep(remain)

    async def _reopen_dvt(self) -> None:
        """重建 DVT 截图会话（隧道与 HID 不动）。"""
        from pymobiledevice3.services.dvt.instruments.dvt_provider import DvtProvider
        from pymobiledevice3.services.dvt.instruments.screenshot import Screenshot

        logger.warning("iOS 采集重连中（第 %d 次）", self.reconnects + 1)
        with contextlib_suppress():
            if self._dvt is not None:
                await self._dvt.__aexit__(None, None, None)
        self._dvt = None
        self._shot = None
        try:
            provider = DvtProvider(self._rsd)
            self._dvt = await provider.__aenter__()
            service = Screenshot(self._dvt)
            await service.connect()
            self._shot = service
            self.reconnects += 1
            self.error = None
            logger.info("iOS 采集已重连（第 %d 次）", self.reconnects)
        except Exception as exc:
            self.error = f"重连失败: {type(exc).__name__}: {exc}"
            logger.warning("iOS 采集重连失败: %s", self.error)

    def latest_frame(self, timeout: float = 1.0) -> np.ndarray | None:
        if timeout > 0 and self._event.wait(timeout):
            self._event.clear()
        with self._lock:
            return None if self._frame is None else self._frame.copy()

    def latest_encoded(self, timeout: float = 0.0) -> bytes | None:
        """最近一帧的**原始截图字节**（子进程转发用；进程内直接用 latest_frame）。"""
        if timeout > 0:
            self._event.wait(timeout)
        with self._lock:
            return self._encoded

    @property
    def frame_id(self) -> int:
        return self._frame_id

    @property
    def alive(self) -> bool:
        return not self._stop.is_set()

    @property
    def tunnel_alive(self) -> bool:
        """手机隧道是否还握在手里（停放后能不能直接复用）。"""
        tunnel = self._tunnel
        return (
            not self._stop.is_set()
            and self._rsd is not None
            and tunnel is not None
            and getattr(tunnel, "rsd", None) is not None
            and self._loop is not None
            and not self._loop.is_closed()
        )

    def pause(self) -> None:
        """停止截图但保留隧道：手机的开发隧道重新建立可能被系统拒绝，所以断开时不拆。"""
        self._paused = True

    def resume(self, timeout: float = 10.0) -> bool:
        """恢复截图并等到一张**新**画面；超时返回 False（调用方改走重新建立）。"""
        before = self._frame_id
        self.failures = 0
        self.error = None
        self._event.clear()
        self._paused = False
        deadline = time.time() + timeout
        while time.time() < deadline and not self._stop.is_set():
            if self._frame_id != before:
                self.last_frame_at = time.time()
                return True
            time.sleep(0.05)
        self._paused = True
        return False

    def rsd(self) -> Any:
        return self._rsd

    def close(self) -> None:
        """拆隧道；返回时尽量保证库里的进程级单例真的空出来了。幂等。

        以前的写法是 ``run(cleanup(), timeout=10)`` 一把梭：超时就把异常吞掉、照停事件循环，
        最容易留下"额度已经还了、库里的隧道还在"的状态 —— 下一次连接直接撞英文单例异常。
        现在超时会取消清理协程再等一会儿，并且**以库的状态为准**做最后兜底。
        """
        with _router()._TUNNEL_TRANSITION_LOCK:
            self._stop.set()
            loop = self._loop
            thread = self._thread
            if loop is not None and not loop.is_closed():
                from concurrent.futures import TimeoutError as FutureTimeoutError

                async def cleanup() -> None:
                    if self._task is not None:
                        self._task.cancel()
                        with contextlib_suppress():
                            await self._task
                    if self._dvt is not None:
                        with contextlib_suppress():
                            await self._dvt.__aexit__(None, None, None)
                    if self._tunnel is not None:
                        with contextlib_suppress():
                            await self._tunnel.aclose()
                    # aopen 成功、句柄还没挂到 self._tunnel 就被取消/超时的窗口里，
                    # 库里那条隧道只剩 `_active_tunnel` 一个引用：在同一个循环里关掉它。
                    active = _active_tunnel_handle()
                    if active is not None and getattr(active, "serial", None) == self.udid:
                        with contextlib_suppress():
                            await active.aclose()
                    self._task = None
                    self._dvt = None
                    self._shot = None
                    self._tunnel = None
                    self._rsd = None

                future = asyncio.run_coroutine_threadsafe(cleanup(), loop)
                try:
                    future.result(timeout=15.0)
                except FutureTimeoutError:
                    logger.warning("关闭 iOS 隧道超时：取消清理协程 %s", self.udid)
                    future.cancel()
                    with contextlib_suppress():
                        future.result(3.0)
                except Exception:
                    logger.warning("关闭 iOS 隧道时出错: %s", self.udid, exc_info=True)
                with contextlib_suppress():
                    loop.call_soon_threadsafe(loop.stop)
            if thread is not None:
                thread.join(timeout=2)
            if loop is not None and not loop.is_closed():
                # 只 stop 不 close 会漏掉循环自己的 self-pipe（ResourceWarning），
                # 半开状态下反复重连尤其明显。
                with contextlib_suppress():
                    loop.close()
            self._loop = None
            self._thread = None
            if not _router()._userspace_tunnel_active():
                _router()._clear_live_session(self)
            else:
                logger.warning("iOS 隧道仍未释放（%s）：留给下一次连接接管", self.udid)
