"""Collector service: op dispatch, one active session, asynchronous jobs."""

from __future__ import annotations

import shutil
import sqlite3
import sys
import threading
import time
from datetime import datetime
from pathlib import Path
from typing import Any

from . import backends, upstream
from .model import Job, Session, new_id

VERSION = "1.0.0"


def _require_str(payload: dict[str, Any], key: str) -> str:
    value = payload.get(key)
    if not isinstance(value, str) or not value.strip():
        raise ValueError(f"{key} 必须是非空字符串")
    return value.strip()


def _friendly(exc: BaseException) -> str:
    text = str(exc).strip()
    if text:
        return text
    return exc.__class__.__name__


class Service:
    def __init__(
        self,
        client_dir: Path,
        adb_path: str | None = None,
        data_dir: Path | None = None,
    ) -> None:
        self._client_dir = Path(client_dir).resolve()
        self._adb_path = adb_path
        self._data_dir: Path | None = None
        self._exports_dir: Path | None = None
        self._sessions: dict[str, Session] = {}
        self._jobs: dict[str, Job] = {}
        self._lock = threading.RLock()
        self._active_id: str | None = None
        self._apps_cache: dict[str, tuple[float, list[dict[str, Any]]]] = {}
        if data_dir is not None:
            self.prepare_data_dir(data_dir)

    # ------------------------------------------------------------------
    # lifecycle
    # ------------------------------------------------------------------

    def prepare_data_dir(self, data_dir: Path | str) -> None:
        data_dir = Path(data_dir).resolve()
        work = data_dir / "work"
        work.mkdir(parents=True, exist_ok=True)
        exports = work / "exports"
        exports.mkdir(parents=True, exist_ok=True)
        self._data_dir = data_dir
        self._exports_dir = exports
        upstream.bootstrap(self._client_dir, work, self._adb_path)

    def handle(self, payload: dict[str, Any]) -> dict[str, Any]:
        if not isinstance(payload, dict):
            raise ValueError("请求必须是 JSON 对象")
        op = payload.get("op")
        if not isinstance(op, str) or not op.strip():
            raise ValueError("op 必须是非空字符串")
        op = op.strip()

        data_dir = payload.get("dataDir")
        if isinstance(data_dir, str) and data_dir.strip() and self._data_dir is None:
            self.prepare_data_dir(data_dir)
        if self._data_dir is None and op != "hello":
            raise RuntimeError("采集组件尚未初始化（缺少 dataDir）")

        handler = getattr(self, "_op_" + op.replace(".", "_"), None)
        if handler is None:
            raise ValueError(f"未知操作: {op}")
        return handler(payload)

    # ------------------------------------------------------------------
    # ops: capability / devices / apps / metrics
    # ------------------------------------------------------------------

    def _op_hello(self, payload: dict[str, Any]) -> dict[str, Any]:
        assets = {
            "apk": (self._client_dir / "deps" / "app" / "happyperf.apk").is_file(),
            "dex": (self._client_dir / "deps" / "dex" / "happy_perf.dex").is_file(),
            "daemon": (self._client_dir / "deps" / "daemon" / "arm64-v8a" / "happyperf_daemon").is_file(),
            "adb": bool(self._adb_path) or self._bundled_adb_ready(),
            "tunnel": self._has_tunnel(),
            "windows": (self._client_dir / "deps" / "windows" / "happyperf_windows.dll").is_file(),
        }
        return {
            "version": VERSION,
            "platforms": backends.supported_platforms(),
            "assets": assets,
            "dataDir": str(self._data_dir) if self._data_dir else None,
            "activeSession": self._active_id,
        }

    def _has_tunnel(self) -> bool:
        from paths import host_platform_tag

        root = self._client_dir / "deps" / "tunnel"
        name = "HappyIOSTunnel.exe" if sys.platform == "win32" else "HappyIOSTunnel"
        return (root / host_platform_tag() / name).is_file() or (root / name).is_file()

    def _bundled_adb_ready(self) -> bool:
        from devices.android import utils

        try:
            return Path(utils.get_adb_exe()).is_file()
        except Exception:
            return False

    def _op_devices_list(self, _payload: dict[str, Any]) -> dict[str, Any]:
        return {"devices": backends.list_devices()}

    def _op_apps_list(self, payload: dict[str, Any]) -> dict[str, Any]:
        device_id = _require_str(payload, "deviceId")
        platform = str(payload.get("platform") or "android").strip().lower()
        now = time.time()
        key = (device_id, platform)
        cached = self._apps_cache.get(key)
        if cached and now - cached[0] < 30:
            return {"apps": cached[1]}
        apps = backends.list_apps(device_id, platform)
        self._apps_cache[key] = (now, apps)
        return {"apps": apps}

    def _op_processes_list(self, payload: dict[str, Any]) -> dict[str, Any]:
        device_id = _require_str(payload, "deviceId")
        return {"processes": backends.list_processes(device_id)}

    def _op_metrics_list(self, payload: dict[str, Any]) -> dict[str, Any]:
        platform = str(payload.get("platform") or "android").strip().lower()
        mode = str(payload.get("mode") or "usb").strip().lower()
        if mode not in {"usb", "wifi"}:
            raise ValueError("mode 必须是 usb 或 wifi")
        return {"metrics": backends.metric_defs(platform, mode)}

    # ------------------------------------------------------------------
    # ops: session
    # ------------------------------------------------------------------

    def _op_session_start(self, payload: dict[str, Any]) -> dict[str, Any]:
        platform = str(payload.get("platform") or "android").strip().lower()
        supported = backends.supported_platforms()
        if platform not in supported:
            raise ValueError(f"当前组件不支持 {platform}（可用：{', '.join(supported)}）")
        device_id = _require_str(payload, "deviceId")
        package = _require_str(payload, "package")
        mode = str(payload.get("mode") or "usb").strip().lower()
        if mode not in {"usb", "wifi"}:
            raise ValueError("mode 必须是 usb 或 wifi")

        devices = backends.list_devices()
        if device_id not in {item["id"] for item in devices}:
            raise ValueError(f"设备 {device_id} 未连接；请先刷新设备列表")

        raw_metrics = payload.get("metrics")
        metrics = [str(item) for item in raw_metrics] if isinstance(raw_metrics, list) else []
        if not metrics:
            metrics = backends.default_metrics(platform, mode)
        metrics = backends.filter_metrics(platform, metrics, mode)
        if not metrics:
            raise ValueError("没有可用的指标（检查测试模式与指标勾选）")

        with self._lock:
            active = self._sessions.get(self._active_id or "")
            if active is not None and active.state in {"starting", "running", "stopping"}:
                raise RuntimeError("已有采集会话在运行，请先停止")
            case_name = str(payload.get("name") or "").strip()
            if not case_name:
                case_name = f"{device_id}_{datetime.now().strftime('%Y%m%d_%H%M%S')}"
            session = Session(
                id=new_id("sess"),
                device_id=device_id,
                platform=platform,
                mode=mode,
                package=package,
                case_name=case_name,
                metrics=metrics,
                output_dir=str(self._exports_dir),
            )
            job = Job("start")
            self._sessions[session.id] = session
            self._jobs[job.id] = job
            self._active_id = session.id

        thread = threading.Thread(
            target=self._run_start,
            args=(session, job),
            name=f"happyperf-start-{session.id}",
            daemon=True,
        )
        thread.start()
        return {"jobId": job.id, "sessionId": session.id}

    def _run_start(self, session: Session, job: Job) -> None:
        job.state = "running"
        try:
            adapter = backends.start(
                session,
                on_samples=session.append_samples,
                on_screenshot=session.append_screenshot,
                set_stage=job.set_stage,
            )
            session.adapter = adapter
            if job.cancelled:
                backends.stop(adapter)
                session.state = "cancelled"
                job.state = "cancelled"
                job.stage = "已取消"
                return
            session.started_at_ns = backends.now_ns()
            session.state = "running"
            job.done({"sessionId": session.id})
        except BaseException as exc:
            session.state = "failed"
            session.error = _friendly(exc)
            job.fail(session.error)
            try:
                backends.stop(session.adapter)
            except Exception:
                pass

    def _op_session_poll(self, payload: dict[str, Any]) -> dict[str, Any]:
        session = self._session(payload)
        cursor = payload.get("cursor")
        if cursor is None:
            cursor = 0
        if not isinstance(cursor, int) or isinstance(cursor, bool) or cursor < 0:
            raise ValueError("cursor 必须是非负整数")
        if session.state == "running":
            error = backends.collection_error(session.adapter)
            if error:
                session.state = "failed"
                session.error = error
        return session.poll(cursor)

    def _op_session_stop(self, payload: dict[str, Any]) -> dict[str, Any]:
        session = self._session(payload)
        if session.state == "stopped":
            return {"alreadyStopped": True}
        with self._lock:
            job = Job("stop")
            self._jobs[job.id] = job
        thread = threading.Thread(
            target=self._run_stop,
            args=(session, job),
            name=f"happyperf-stop-{session.id}",
            daemon=True,
        )
        thread.start()
        return {"jobId": job.id}

    def _run_stop(self, session: Session, job: Job) -> None:
        job.state = "running"
        session.state = "stopping"
        try:
            job.set_stage("停止采集", 10)
            backends.stop(session.adapter)
            job.set_stage("导出 CSV", 60)
            backends.export(session.adapter)
            csv_path, zip_path = backends.export_paths(session)
            session.csv_path = csv_path
            session.zip_path = zip_path
            session.stopped_at_ns = backends.now_ns()
            session.state = "stopped"
            job.done(
                {
                    "sessionId": session.id,
                    "csvPath": csv_path,
                    "zipPath": zip_path,
                    "sampleCount": len(session.samples),
                }
            )
        except BaseException as exc:
            session.state = "failed"
            session.error = _friendly(exc)
            job.fail(session.error)

    def _op_job_get(self, payload: dict[str, Any]) -> dict[str, Any]:
        job = self._job(payload)
        return job.as_dict()

    def _op_job_cancel(self, payload: dict[str, Any]) -> dict[str, Any]:
        job = self._job(payload)
        job.cancel()
        if job.state == "queued":
            job.state = "cancelled"
            job.stage = "已取消"
        return {"cancelled": True}

    # ------------------------------------------------------------------
    # ops: history / export
    # ------------------------------------------------------------------

    def _op_sessions_list(self, _payload: dict[str, Any]) -> dict[str, Any]:
        database_dir = Path(self._data_dir or ".") / "work" / "cache" / "database"
        rows: list[dict[str, Any]] = []
        if database_dir.is_dir():
            for db_path in database_dir.glob("*/*.db"):
                try:
                    rows.extend(self._read_session_meta(db_path))
                except (sqlite3.Error, OSError, ValueError):
                    continue
        rows.sort(key=lambda item: int(item.get("startedAt") or 0), reverse=True)
        return {"sessions": rows[:50]}

    @staticmethod
    def _read_session_meta(db_path: Path) -> list[dict[str, Any]]:
        connection = sqlite3.connect(f"file:{db_path}?mode=ro", uri=True, timeout=2.0)
        try:
            meta = connection.execute(
                "SELECT session_id, device_id, case_name, package_name, platform, test_mode,"
                " started_at_ns, ended_at_ns, status FROM session_meta"
            ).fetchall()
            count = connection.execute("SELECT COUNT(*) FROM samples").fetchone()[0]
        finally:
            connection.close()
        result = []
        for row in meta:
            result.append(
                {
                    "id": str(row[0]),
                    "deviceId": str(row[1]),
                    "caseName": str(row[2]),
                    "package": str(row[3]),
                    "platform": str(row[4]),
                    "mode": str(row[5]),
                    "startedAt": int(row[6] or 0),
                    "endedAt": int(row[7] or 0) if row[7] is not None else None,
                    "status": str(row[8]),
                    "sampleCount": int(count),
                }
            )
        return result

    def _op_export(self, payload: dict[str, Any]) -> dict[str, Any]:
        session_id = _require_str(payload, "sessionId")
        target = _require_str(payload, "dir")
        target_path = Path(target).expanduser().resolve()
        if not target_path.is_absolute():
            raise ValueError("导出目录必须是绝对路径")
        target_path.mkdir(parents=True, exist_ok=True)

        session = self._sessions.get(session_id)
        csv_path = session.csv_path if session else None
        zip_path = session.zip_path if session else None
        if not csv_path:
            # 历史会话：用 HappyPerf 自带的恢复导出，按 session_id 找库。
            from exporters.recovery_exporter import RecoveryExporter

            code = RecoveryExporter.export_session(session_id, str(target_path))
            if code != 0:
                raise RuntimeError("历史会话导出失败（可能已被新的采集覆盖）")
            return {"csvDir": str(target_path), "zipPath": None}

        copied_csv = target_path / Path(csv_path).name
        shutil.copy2(csv_path, copied_csv)
        copied_zip = None
        if zip_path and Path(zip_path).is_file():
            copied_zip = target_path / Path(zip_path).name
            shutil.copy2(zip_path, copied_zip)
        return {
            "csvPath": str(copied_csv),
            "zipPath": str(copied_zip) if copied_zip else None,
        }

    # ------------------------------------------------------------------
    # helpers
    # ------------------------------------------------------------------

    def _session(self, payload: dict[str, Any]) -> Session:
        session_id = _require_str(payload, "sessionId")
        with self._lock:
            session = self._sessions.get(session_id)
        if session is None:
            raise ValueError("未知会话（组件可能已重启）")
        return session

    def _job(self, payload: dict[str, Any]) -> Job:
        job_id = _require_str(payload, "jobId")
        with self._lock:
            job = self._jobs.get(job_id)
        if job is None:
            raise ValueError("未知任务")
        return job

    def shutdown(self) -> dict[str, Any]:
        with self._lock:
            session = self._sessions.get(self._active_id or "")
        if session is not None and session.state in {"starting", "running", "stopping"}:
            try:
                backends.stop(session.adapter)
            except Exception:
                pass
            session.state = "stopped"
        backends.close_tunnels()
        return {"ok": True}
