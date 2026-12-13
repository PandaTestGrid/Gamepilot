"""工具内训练任务（PIVOT v1）：单任务锁 + 状态机 + 训练宿主解析 + 子进程 NDJSON 解析。

前端点「开始训练」→ `model.train.start` → 本模块：

1. 单任务锁：同一时刻只允许一个训练（再开报「已有训练任务在运行」）；
2. 状态机：`preparing → dataset → training → saving → done / cancelled / failed`；
3. 用 `training_dataset.export(root, <临时目录>)` 把当前工作区数据导到内部临时目录
   （用户不可见，`finally` 清理）；
4. 生成 `job.json`，按顺序解析**训练宿主**（见 `resolve_trainer_command`）：
   ① 组件 manifest `capabilities` 含 `train` → `[组件 exe, --train, --job, job]`；
   ② 环境 `GAMEPILOT_YOLO_TRAINER_PYTHON` 指向已装 ultralytics 的 Python →
      `[python, engine/packaging/yolo_train_entry.py, --job, job]`；
   ③ 都不可用 → 中文错误 + 修复指引；
5. 起子进程读 stdout NDJSON（`yolo_trainer` 写的 progress/done/error），回调进度事件；
   超时按 epochs×数据量估算（下限 10 分钟），取消 terminate→kill；
6. 成功：best.pt 复制到 `yolo_component.model_dir()` 为 `<name>.pt`，并写同名
   `<name>.json` 登记（schemaVersion/ modelType=fixed / classes / base / metrics / epochs /
   createdAt / device / source）；登记是模型类型的唯一事实来源。

训练依赖（torch/ultralytics）**不在引擎 venv**：引擎只负责调度与数据，训练进程在宿主环境里跑。
"""

from __future__ import annotations

import contextlib
import json
import logging
import os
import re
import shutil
import subprocess
import sys
import tempfile
import threading
import time
import uuid
from collections.abc import Callable, Mapping, Sequence
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any, BinaryIO

from ..worker_process import spawn_worker, stop_worker
from ..yolo import yolo_component
from ..yolo.yolo_trainer import DEFAULT_BASE as DEFAULT_BASE
from . import training_dataset as training_dataset  # 测试/外部替身经 training_jobs.training_dataset 访问
from . import training_methods, training_snapshot

logger = logging.getLogger("gamepilot.training")

#: 训练宿主 Python（已安装 ultralytics）的环变量
TRAINER_PYTHON_ENV = "GAMEPILOT_YOLO_TRAINER_PYTHON"
#: 入口脚本需要的 engine/src 路径（缺省按脚本位置推）
ENGINE_SRC_ENV = "GAMEPILOT_YOLO_TRAINER_ENGINE_SRC"
#: 组件 manifest 声明训练能力用的键值
TRAIN_CAPABILITY = "train"
#: 已发布组件里训练入口参数不兼容（manifest 声明 train，但 exe 只认 `--job`）的版本。
#: 这些版本一律按"不支持原生训练"处理：有独立 trainer venv 就走 fallback，没有就报清晰错误。
BROKEN_TRAIN_COMPONENTS = frozenset({"0.2.1-stdout-fix"})
#: 模型文件名白名单（避免路径穿越/中文/空格）
MODEL_NAME_RE = re.compile(r"^[a-zA-Z0-9._-]+$")
#: 训练宿主不可用时的错误文案（带修复指引；docs/rpc.md 同口径）
NO_TRAINER_MESSAGE = (
    "需要可训练环境：设置 GAMEPILOT_YOLO_TRAINER_PYTHON 指向已安装 ultralytics 的 Python，或安装支持训练的 AI 组件"
)
#: 分类器只能在训练 venv 里训练（AI 组件里没有分类器训练代码）
NO_CLASSIFIER_TRAINER_MESSAGE = (
    "分类器训练需要装有 torch 的训练环境：设置 GAMEPILOT_YOLO_TRAINER_PYTHON 指向装好 torch、opencv-python、"
    "onnx 的 Python（默认位置 %APPDATA%\\gamepilot\\trainer-venv）；AI 组件不支持分类器训练"
)
#: 单任务状态
TERMINAL_STATES = frozenset({"done", "cancelled", "failed"})
#: epochs×图片数 → 预计秒数（1 张图 1 个 epoch 按 2s 估，下限 10 分钟）
SECONDS_PER_IMAGE_EPOCH = 2.0
MIN_TIMEOUT_SECONDS = 600.0
#: 失败通知只读取 stderr 尾部；完整日志留在配置目录，不进入内存/RPC。
STDERR_TAIL_BYTES = 16 * 1024
#: 内置预训练基座（v3.1：baseModel 可选）
BUILTIN_BASES = ("yolo11n.pt", "yolo11s.pt")


@dataclass(frozen=True)
class TrainRequest:
    """`model.train.start` 已校验过的参数。"""

    name: str = ""
    base: str = DEFAULT_BASE
    epochs: int = 100
    imgsz: int = 640
    batch: int = 8
    device: str = "auto"
    #: v3.1 训练范围：只训练这些类别 / 只使用这些工作流的示例（空 = 全部）
    classes: tuple[str, ...] = ()
    sources: tuple[str, ...] = ()
    val_ratio: float = 0.2
    annotation_snapshot: training_snapshot.AnnotationSnapshot | None = None
    #: `yolo` | `classifier`；`merge_classes` 只用于 yolo（定位器：合并成单类 `目标`）
    method: str = "yolo"
    merge_classes: bool = False
    #: `frame`（按画面，yolo 现状）| `group`（按来源录像整组切分）
    split_by: str = "frame"
    classifier: training_methods.ClassifierOptions | None = None
    #: 与 `annotation_snapshot.images` 等长；`null | {recordingId, frameIndex}`
    image_sources: tuple[dict[str, Any] | None, ...] | None = None


@dataclass(frozen=True)
class TrainerLaunch:
    """训练子进程的命令 + 环境。"""

    command: list[str]
    env: dict[str, str]


@dataclass
class TrainJob:
    """一个训练任务的运行态快照（字段在锁内改）。"""

    job_id: str
    name: str
    state: str = "preparing"
    epoch: int = 0
    epochs: int = 100
    progress: float = 0.0
    metrics: dict[str, float] = field(default_factory=dict)
    error: str | None = None
    model: str | None = None
    classes: list[str] = field(default_factory=list)
    #: 数据集摘要 `{images, classes}`（dataset 阶段完成后记录，供训练弹窗展示）
    dataset: dict[str, Any] = field(default_factory=dict)
    #: 每 epoch 曲线点 `{epoch, mAP50?, mAP50_95?, precision?, recall?, loss?}`（status 返回）
    history: list[dict[str, Any]] = field(default_factory=list)
    base: str = DEFAULT_BASE
    #: 增量训练时记录父模型名（baseModel 是 models 目录里已有模型）；从零/预训练基座为空
    parent_model: str = ""
    device: str = "auto"
    images: int = 0
    started_at: float = 0.0
    method: str = "yolo"
    #: classifier 训练报告（`report` 事件；仅 done 之后随 status/通知返回）
    report: dict[str, Any] | None = None

    def done(self) -> bool:
        return self.state in TERMINAL_STATES


class _TrainingCancelledError(Exception):
    """内部：协作取消（不是失败）。"""


# --------------------------------------------------------------------------- #
# 训练宿主解析
# --------------------------------------------------------------------------- #


def engine_src_dir() -> Path:
    """`core/training/training_jobs.py` → engine/src。"""
    return Path(__file__).resolve().parents[3]


def frozen_bundle_dir() -> Path | None:
    """PyInstaller 单文件 sidecar 的运行时解压目录；开发态返回 None。

    安装包里的引擎没有 `engine/src` 源码树，所以训练 bootstrap 入口与它需要的
    `gamepilot.core.yolo.yolo_trainer` 源码会作为 data 一起打进 sidecar（见
    `packaging/build_sidecar.py`），运行时从 `sys._MEIPASS` 下的固定位置取。
    """
    base = getattr(sys, "_MEIPASS", None)
    if not base:
        return None
    path = Path(str(base))
    return path if path.is_dir() else None


def trainer_entry_path() -> Path:
    """训练 bootstrap 入口：打包态取 sidecar 内置副本，开发态取 `engine/packaging/yolo_train_entry.py`。"""
    bundle = frozen_bundle_dir()
    if bundle is not None:
        bundled = bundle / "packaging" / "yolo_train_entry.py"
        if bundled.is_file():
            return bundled
    return engine_src_dir().parent / "packaging" / "yolo_train_entry.py"


def trainer_engine_src() -> Path:
    """训练子进程要注入 `sys.path` 的源码根：打包态是 sidecar 内置的 `trainer-src`。"""
    bundle = frozen_bundle_dir()
    if bundle is not None:
        bundled = bundle / "trainer-src"
        if (bundled / "gamepilot").is_dir():
            return bundled
    return engine_src_dir()


def default_trainer_python(environ: Mapping[str, str] | None = None) -> str | None:
    """默认训练宿主：用户数据目录下安装 ultralytics 的 trainer venv（不存在返回 None）。

    约定位置（首次使用可手动创建一次，见 docs/rpc.md）：
    - Windows：`%APPDATA%/gamepilot/trainer-venv/Scripts/python.exe`
    - 其它：`$XDG_DATA_HOME/gamepilot/trainer-venv/bin/python`（回退 `~/.local/share`）
    - 仓库内开发用：`engine/.trainer-venv/...`（gitignored）
    """
    env = os.environ if environ is None else environ
    candidates: list[Path] = []
    if os.name == "nt":
        appdata = str(env.get("APPDATA") or "").strip()
        if appdata:
            candidates.append(Path(appdata) / "gamepilot" / "trainer-venv" / "Scripts" / "python.exe")
    else:
        data_home = str(env.get("XDG_DATA_HOME") or "").strip()
        base = Path(data_home) if data_home else Path(str(env.get("HOME") or "~")).expanduser() / ".local" / "share"
        candidates.append(base / "gamepilot" / "trainer-venv" / "bin" / "python")
    repo = (
        engine_src_dir().parent
        / ".trainer-venv"
        / ("Scripts" if os.name == "nt" else "bin")
        / ("python.exe" if os.name == "nt" else "python")
    )
    candidates.append(repo)
    for candidate in candidates:
        if candidate.is_file():
            return str(candidate)
    return None


def resolve_trainer_command(
    job_path: str,
    *,
    worker_exe: Path | None,
    capabilities: Sequence[object],
    python_env: str | None,
    entry_path: Path,
    method: str = "yolo",
) -> list[str]:
    """训练宿主三态解析（纯函数，便于单测）：

    ① 组件 manifest 有 `train` 能力且 exe 存在 → 组件 exe `--train`；
    ② `GAMEPILOT_YOLO_TRAINER_PYTHON`（或默认 trainer venv，见 `default_trainer_python`）
       存在且入口脚本存在 → python + 入口脚本；
    ③ 否则抛 `RuntimeError(NO_TRAINER_MESSAGE)`。
    """
    caps = {item for item in capabilities if isinstance(item, str)}
    if method == "classifier":
        # 组件 exe 里没有分类器训练代码：只认 trainer python + 入口脚本
        if python_env and Path(python_env).is_file() and Path(entry_path).is_file():
            return [str(python_env), str(entry_path), "--job", str(job_path)]
        raise RuntimeError(NO_CLASSIFIER_TRAINER_MESSAGE)
    if worker_exe is not None and Path(worker_exe).is_file() and TRAIN_CAPABILITY in caps:
        return [str(worker_exe), "--train", "--job", str(job_path)]
    if python_env and Path(python_env).is_file() and Path(entry_path).is_file():
        return [str(python_env), str(entry_path), "--job", str(job_path)]
    raise RuntimeError(NO_TRAINER_MESSAGE)


def build_launch(job_path: str, *, env: Mapping[str, str] | None = None, method: str = "yolo") -> TrainerLaunch:
    """按当前环境/已装组件解析训练命令，并补齐子进程环境。"""
    base_env = dict(os.environ if env is None else env)
    try:
        component = yolo_component.status()
    except Exception:  # 组件状态读取失败时退 dev 路径，而不是直接失败
        logger.warning("读取 AI 组件状态失败，尝试 dev 训练宿主", exc_info=True)
        component = {}
    raw_manifest = component.get("manifest")
    manifest: dict[str, Any] = raw_manifest if isinstance(raw_manifest, dict) else {}
    raw_capabilities = manifest.get("capabilities")
    capabilities: list[object] = raw_capabilities if isinstance(raw_capabilities, list) else []
    python_env = base_env.get(TRAINER_PYTHON_ENV) or default_trainer_python(base_env)
    entry_path = trainer_entry_path()
    # 已发布组件的训练入口可能声明了 train 却只认 --job（真实 argparse 退出码 2）。
    # 这类版本一律不走原生训练：有独立 trainer（含打包态内置 bootstrap）就走 fallback，
    # 没有就抛 NO_TRAINER_MESSAGE，绝不把子进程的 argparse 报错当训练失败甩给用户。
    if str(manifest.get("version")) in BROKEN_TRAIN_COMPONENTS:
        logger.warning(
            "已安装的 %s 训练入口有参数缺陷，改用独立训练环境（需要 %s）",
            manifest.get("version"),
            TRAINER_PYTHON_ENV,
        )
        capabilities = []
    command = resolve_trainer_command(
        job_path,
        worker_exe=yolo_component.worker_exe(),
        capabilities=capabilities,
        python_env=python_env,
        entry_path=entry_path,
        method=method,
    )
    child_env = dict(base_env)
    child_env[ENGINE_SRC_ENV] = str(trainer_engine_src())
    child_env.setdefault("PYTHONIOENCODING", "utf-8")
    child_env.setdefault("PYTHONUTF8", "1")
    return TrainerLaunch(command=command, env=child_env)


def estimate_timeout_seconds(epochs: int, images: int) -> float:
    """训练超时估算：epochs×图片数×2s，下限 10 分钟。"""
    return max(MIN_TIMEOUT_SECONDS, float(max(1, epochs)) * float(max(1, images)) * SECONDS_PER_IMAGE_EPOCH)


def validate_model_name(name: str) -> str:
    """模型文件名白名单：字母/数字/点/下划线/连字符（也不允许空）。"""
    value = (name or "").strip()
    if not value:
        raise ValueError("模型名不能为空")
    if not MODEL_NAME_RE.fullmatch(value):
        raise ValueError("模型名只能包含字母、数字、点、下划线、连字符（不能有空格/中文/路径分隔符）")
    return value


def normalize_base_model(name: str) -> str:
    """`baseModel` 规范化：空 → 默认 yolo11n；`yolo11n/s`（可带 .pt）→ 内置基座；否则当模型名。"""
    value = (name or "").strip()
    if not value:
        return DEFAULT_BASE
    lower = value.lower()
    if lower in ("yolo11n", "yolo11n.pt"):
        return "yolo11n.pt"
    if lower in ("yolo11s", "yolo11s.pt"):
        return "yolo11s.pt"
    return validate_model_name(value)


def is_builtin_base(name: str) -> bool:
    return name in BUILTIN_BASES


def resolve_base_model(name: str) -> str:
    """校验 `baseModel`：内置 yolo11n/yolo11s 或 models 目录里已存在的模型（增量训练）。

    返回规范化后的名字；非法/不存在报中文错误（RPC 在 start 时同步返回）。
    """
    base = normalize_base_model(name)
    if base in BUILTIN_BASES:
        return base
    try:
        exists = (yolo_component.model_dir() / base).is_file()
    except OSError:  # pragma: no cover - 模型目录不可读时按不存在处理
        exists = False
    if not exists:
        raise ValueError(f"基础模型「{name}」不存在：可选 yolo11n / yolo11s，或 models 目录里已有的模型")
    return base


def _name_taken(models_dir: Path, name: str) -> bool:
    return (models_dir / f"{name}.pt").exists() or (models_dir / f"{name}.json").exists()


def choose_model_name(requested: str, models_dir: Path, prefix: str = "model") -> str:
    """训练产物的模型名：显式名去重加 `-2`/`-3`；缺省 `model-<YYYYmmdd-HHMM>`。

    缺省名不用工作区名（中文/空格会变文件名问题），固定 ASCII 前缀 + 分钟时间戳。
    """
    if requested:
        base = validate_model_name(requested)
        candidate = base
        index = 2
        while _name_taken(models_dir, candidate):
            candidate = f"{base}-{index}"
            index += 1
        return candidate
    stamp = time.strftime("%Y%m%d-%H%M")
    candidate = f"{prefix}-{stamp}"
    index = 2
    while _name_taken(models_dir, candidate):
        candidate = f"{prefix}-{stamp}-{index}"
        index += 1
    return candidate


def _failure_diagnostics(stderr: BinaryIO) -> str:
    """Read a bounded tail and retain the latest complete failure log outside job_dir."""
    tail = ""
    log_path: Path | None = None
    try:
        stderr.flush()
        stderr.seek(0, os.SEEK_END)
        size = stderr.tell()
        if not size:
            return ""
        stderr.seek(max(0, size - STDERR_TAIL_BYTES))
        tail = stderr.read(STDERR_TAIL_BYTES).decode("utf-8", "replace").strip()
    except OSError:
        logger.warning("读取训练 stderr 失败", exc_info=True)
    pending: Path | None = None
    try:
        from ...config import config_dir

        logs = Path(config_dir()) / "logs"
        logs.mkdir(parents=True, exist_ok=True)
        # A private staging file + atomic replacement avoids following an existing
        # log symlink and retains only the most recent failure (no log accumulation).
        with tempfile.NamedTemporaryFile(prefix="training-", suffix=".log", dir=logs, delete=False) as saved:
            pending = Path(saved.name)
            stderr.seek(0)
            shutil.copyfileobj(stderr, saved, length=64 * 1024)
        destination = logs / "training-worker.log"
        os.replace(pending, destination)
        log_path = destination
        pending = None
        logger.warning("训练进程完整 stderr: %s", log_path)
    except OSError:
        logger.warning("保存训练 stderr 日志失败", exc_info=True)
    finally:
        if pending is not None:
            try:
                pending.unlink(missing_ok=True)
            except OSError:
                logger.warning("清理训练日志暂存文件失败", exc_info=True)
    details = f"\n训练进程 stderr（末尾）:\n{tail}" if tail else ""
    if log_path is not None:
        details += f"\n完整诊断日志: {log_path}"
    return details


# --------------------------------------------------------------------------- #
# 任务管理
# --------------------------------------------------------------------------- #


class TrainingJobs:
    """单任务训练调度器（进程内单例由 `rpc/training.py` 持有）。"""

    def __init__(self) -> None:
        self._lock = threading.Lock()
        self._job: TrainJob | None = None
        self._process: subprocess.Popen[bytes] | None = None
        self._cancel = threading.Event()
        self._thread: threading.Thread | None = None

    # ---------- 对外 API ----------

    def start(self, root: str, request: TrainRequest, on_event: Callable[[dict[str, Any]], None]) -> dict[str, str]:
        """起一个后台训练任务；已有任务在跑时报中文错误。返回 `{jobId, name, method}`。"""
        with self._lock:
            if self._job is not None and not self._job.done():
                raise RuntimeError("已有训练任务在运行")
            try:
                name = training_methods.plan_for(request.method, request.merge_classes).choose_name(request.name)
            except OSError as error:
                raise ValueError(f"无法确定模型目录: {error}") from error
            job_id = uuid.uuid4().hex[:12]
            job = TrainJob(
                job_id=job_id,
                name=name,
                epochs=request.epochs,
                base=request.base,
                device=request.device,
                started_at=time.monotonic(),
                method=request.method,
            )
            self._job = job
            self._cancel = threading.Event()
            thread = threading.Thread(
                target=self._run,
                args=(job, request, root, on_event, self._cancel),
                name=f"model-train-{job_id}",
                daemon=True,
            )
            self._thread = thread
        try:
            thread.start()
        except Exception as error:
            with self._lock:
                job.state = "failed"
                job.error = str(error) or type(error).__name__
                self._thread = None
            raise
        return {"jobId": job_id, "name": name, "method": request.method}

    def current(self) -> dict[str, Any] | None:
        """当前/最近一次训练任务的快照；从没训练过返回 None。

        界面重开（关掉弹窗/刷新）后 `jobId` 会丢，靠它恢复进度并能取消，
        否则用户只会看到「已有训练任务在运行」却不知道该任务是什么、跑没跑。
        """
        with self._lock:
            job = self._job
            if job is None:
                return None
            return self._payload(job, include_history=True)

    def status(self, job_id: str) -> dict[str, Any]:
        with self._lock:
            job = self._require(job_id)
            return self._payload(job, include_history=True)

    def cancel(self, job_id: str) -> dict[str, bool]:
        with self._lock:
            job = self._require(job_id)
            if job.done():
                return {"cancelled": False}
            cancel = self._cancel
            process = self._process
        cancel.set()
        if process is not None:
            stop_worker(process)
        return {"cancelled": True}

    def wait(self, job_id: str, timeout: float) -> dict[str, Any]:
        """等任务到终态（测试/内部用）：超时抛 TimeoutError。"""
        deadline = time.monotonic() + timeout
        while time.monotonic() < deadline:
            snapshot = self.status(job_id)
            if str(snapshot.get("state")) in TERMINAL_STATES:
                return snapshot
            time.sleep(0.01)
        raise TimeoutError(f"训练任务 {job_id} 在 {timeout}s 内没有结束")

    # ---------- 内部 ----------

    def _require(self, job_id: str) -> TrainJob:
        job = self._job
        if job is None or job.job_id != job_id:
            raise ValueError(f"没有这个训练任务: {job_id}")
        return job

    def _payload(self, job: TrainJob, *, message: str | None = None, include_history: bool = False) -> dict[str, Any]:
        payload: dict[str, Any] = {
            "jobId": job.job_id,
            "state": job.state,
            "epoch": job.epoch,
            "epochs": job.epochs,
            "progress": job.progress,
            "method": job.method,
        }
        if job.report is not None and job.state == "done":
            payload["report"] = job.report
        if job.metrics:
            payload["metrics"] = dict(job.metrics)
        if job.model:
            payload["model"] = job.model
        if job.error:
            payload["error"] = job.error
        if message:
            payload["message"] = message
        if include_history:
            # 只有 status 带完整曲线/数据集摘要；progress 通知保持轻量
            payload["history"] = [dict(item) for item in job.history]
            payload["dataset"] = dict(job.dataset)
        return payload

    def _set_state(
        self,
        job: TrainJob,
        state: str,
        on_event: Callable[[dict[str, Any]], None],
        *,
        message: str | None = None,
        progress: float | None = None,
    ) -> None:
        with self._lock:
            job.state = state
            if progress is not None:
                job.progress = progress
            payload = self._payload(job, message=message)
        self._notify(on_event, payload)

    def _on_progress(self, job: TrainJob, event: Mapping[str, Any], on_event: Callable[[dict[str, Any]], None]) -> None:
        epoch = int(event.get("epoch") or 0)
        epochs = int(event.get("epochs") or job.epochs or 1)
        raw_metrics = event.get("metrics")
        metrics = {
            str(key): float(value)
            for key, value in (raw_metrics.items() if isinstance(raw_metrics, dict) else ())
            if isinstance(value, (int, float)) and not isinstance(value, bool)
        }
        with self._lock:
            job.epochs = max(1, epochs)
            job.epoch = max(0, min(epoch, job.epochs))
            job.metrics = metrics or job.metrics
            job.progress = round(min(100.0, max(0.0, job.epoch * 100.0 / job.epochs)), 1)
            # 曲线历史：只保留绘图需要的键（loss/各种指标）；同 epoch 重复事件时覆盖；
            # epoch 0 的初始进度（还没有任何指标）不进曲线
            point: dict[str, Any] = {"epoch": job.epoch}
            for key in ("mAP50", "mAP50_95", "precision", "recall", "loss", "valLoss", "accuracy", "valAccuracy"):
                if key in metrics:
                    point[key] = metrics[key]
            if len(point) == 1 and job.epoch == 0:
                payload = self._payload(job)
            else:
                if job.history and job.history[-1].get("epoch") == job.epoch:
                    job.history[-1] = point
                else:
                    job.history.append(point)
                payload = self._payload(job)
        self._notify(on_event, payload)

    def _on_log(self, job: TrainJob, event: Mapping[str, Any], on_event: Callable[[dict[str, Any]], None]) -> None:
        """子进程的阶段文字（`log`）：状态不变，只转成带 `message` 的进度通知。"""
        message = str(event.get("message") or "").strip()
        if not message:
            return
        with self._lock:
            payload = self._payload(job, message=message)
        self._notify(on_event, payload)

    @staticmethod
    def _notify(on_event: Callable[[dict[str, Any]], None], payload: dict[str, Any]) -> None:
        try:
            on_event(payload)
        except Exception:  # 通知失败不能影响训练
            logger.warning("训练进度通知失败", exc_info=True)

    def _on_timeout(self, job: TrainJob, cancel: threading.Event) -> None:
        with self._lock:
            if job.done():
                return
            job.error = "训练超时（可按 epochs×数据量调大超时或减少训练量）"
            process = self._process
        if process is not None:
            stop_worker(process)

    def _run(
        self,
        job: TrainJob,
        request: TrainRequest,
        root: str,
        on_event: Callable[[dict[str, Any]], None],
        cancel: threading.Event,
    ) -> None:
        job_dir: str | None = None
        timer: threading.Timer | None = None
        process: subprocess.Popen[bytes] | None = None
        stderr_log: BinaryIO | None = None
        try:
            job_dir = tempfile.mkdtemp(prefix="gamepilot-train-")
            self._set_state(job, "preparing", on_event, message="准备训练数据")
            plan = training_methods.plan_for(request.method, request.merge_classes)
            if request.annotation_snapshot is not None:
                snapshot_dir = os.path.join(job_dir, "snapshot")
                if request.image_sources is None:
                    root = training_snapshot.materialize(request.annotation_snapshot, snapshot_dir)
                else:
                    root = training_snapshot.materialize(request.annotation_snapshot, snapshot_dir, request.image_sources)
            dataset_dir = os.path.join(job_dir, "dataset")
            exported = plan.export_dataset(root, dataset_dir, request)
            raw_classes = exported.get("classes")
            classes = raw_classes if isinstance(raw_classes, list) else []
            job.classes = [
                str(item.get("label") or "") for item in classes if isinstance(item, dict) and item.get("label")
            ]
            job.images = int(exported.get("images") or 0)
            val_fallback = bool(exported.get("valFallback"))
            job.dataset = {
                "images": job.images,
                "classes": list(job.classes),
                "valFallback": val_fallback,
                **plan.dataset_summary(exported),
            }
            if cancel.is_set():
                raise _TrainingCancelledError
            dataset_message = f"训练数据 {job.images} 张 / {len(job.classes)} 类"
            if request.method == "classifier":
                dataset_message = f"训练数据 {job.images} 张 / {job.dataset.get('boxes', 0)} 个框 / {len(job.classes)} 类"
            self._set_state(
                job,
                "dataset",
                on_event,
                message=dataset_message + ("（验证集不足，已用训练图兜底；指标仅供参考）" if val_fallback else ""),
            )

            job_path = os.path.join(job_dir, "job.json")
            payload = plan.job_payload(request, job, dataset_dir, job_dir)
            with open(job_path, "w", encoding="utf-8") as handle:
                json.dump(payload, handle, ensure_ascii=False, indent=2)

            # yolo 保持历史调用签名（外部替身/测试按旧签名工作）
            launch = build_launch(job_path, method=request.method) if request.method != "yolo" else build_launch(job_path)
            # A real file cannot fill up like an unread PIPE. TemporaryFile also
            # guarantees deletion after closing on Windows, including cancellation.
            # Must stay open through the except diagnostics handler; closed in finally.
            stderr_log = tempfile.TemporaryFile(mode="w+b")  # noqa: SIM115
            with self._lock:
                if job.done():
                    raise _TrainingCancelledError
                job.epochs = request.epochs
                job.state = "training"
                payload_event = self._payload(job, message="开始训练")
                process = spawn_worker(launch.command, env=launch.env, stderr=stderr_log)
                self._process = process
            self._notify(on_event, payload_event)
            if process.stdin is not None:
                process.stdin.close()
            timer = threading.Timer(
                plan.timeout_seconds(request, job, estimate_timeout_seconds(request.epochs, job.images)),
                self._on_timeout,
                args=(job, cancel),
            )
            timer.daemon = True
            timer.start()

            done_event: dict[str, Any] | None = None
            if process.stdout is not None:
                try:
                    for raw_line in iter(process.stdout.readline, b""):
                        line = raw_line.decode("utf-8", "replace").strip()
                        if not line:
                            continue
                        try:
                            event = json.loads(line)
                        except ValueError:
                            logger.debug("忽略训练进程非 JSON 输出: %s", line)
                            continue
                        if not isinstance(event, dict):
                            continue
                        kind = str(event.get("type") or "")
                        if kind == "progress":
                            self._on_progress(job, event, on_event)
                        elif kind == "log":
                            self._on_log(job, event, on_event)
                        elif kind == "report":
                            raw_report = event.get("report")
                            with self._lock:
                                job.report = raw_report if isinstance(raw_report, dict) else None
                        elif kind == "done":
                            done_event = event
                        elif kind == "error":
                            with self._lock:
                                job.error = str(event.get("message") or "训练失败")
                except (OSError, ValueError):
                    pass
            returncode = process.wait()
            with self._lock:
                self._process = None
            if cancel.is_set():
                raise _TrainingCancelledError
            if job.error:
                raise RuntimeError(job.error)
            if returncode != 0:
                raise RuntimeError(f"训练进程退出码 {returncode}")
            if done_event is None:
                raise RuntimeError("训练结束但没有返回模型路径")

            self._set_state(job, "saving", on_event, message="保存模型")
            artifact = plan.finish(job, done_event)
            with self._lock:
                job.model = artifact
            self._set_state(job, "done", on_event, message=f"训练完成：{artifact}", progress=100.0)
        except _TrainingCancelledError:
            with self._lock:
                job.state = "cancelled"
                job.error = None
                payload = self._payload(job, message="训练已取消")
            self._notify(on_event, payload)
        except Exception as error:
            logger.exception("训练任务失败: %s", job.job_id)
            # Stop the child before reading/copying stderr or closing its backing
            # file; exceptions can occur before the normal process.wait().
            if process is not None:
                with contextlib.suppress(Exception):
                    stop_worker(process)
            details = _failure_diagnostics(stderr_log) if stderr_log is not None else ""
            with self._lock:
                job.state = "failed"
                job.error = (str(error) or type(error).__name__) + details
                payload = self._payload(job)
            self._notify(on_event, payload)
        finally:
            if timer is not None:
                timer.cancel()
            if process is not None:
                with contextlib.suppress(Exception):
                    stop_worker(process)
            if stderr_log is not None:
                stderr_log.close()
            with self._lock:
                self._process = None
            if job_dir is not None:
                shutil.rmtree(job_dir, ignore_errors=True)
