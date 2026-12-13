"""CUDA 故障熔断：worker 在 CUDA 报错后，本进程不能每帧重启 CUDA worker。

背景：yolo-worker.log 里出现过上百次 `CUDA error: unknown error`，每次都重新拉起 worker、
重载模型（几十秒），界面表现为“每次检测都很慢”。这里钉住：第一次 GPU 故障被记录并熔断，
之后所有 YoloManager 都直接以 CPU 启动，并且非 GPU 错误不触发熔断。
"""

from __future__ import annotations

import subprocess
from unittest.mock import Mock

import numpy as np
import pytest

from gamepilot.core.yolo import yolo


@pytest.fixture(autouse=True)
def _reset_breaker(monkeypatch: pytest.MonkeyPatch):
    monkeypatch.setattr(yolo, "_cuda_disabled_reason", "")
    yield


def test_gpu_failure_markers_match_cuda_errors() -> None:
    assert yolo._is_gpu_failure(RuntimeError("torch.AcceleratorError: CUDA error: unknown error"))
    assert yolo._is_gpu_failure(RuntimeError("CUDA out of memory"))
    assert not yolo._is_gpu_failure(RuntimeError("示例参考图读不出来"))


def test_trip_records_reason_once_and_forces_cpu() -> None:
    first = yolo.YoloManager()
    first._trip_cuda(RuntimeError("CUDA error: unknown error"))
    assert first._force_cpu is True
    assert yolo._cuda_disabled_reason == "CUDA error: unknown error"

    # 熔断是进程级的：之后新建的 manager 直接是 CPU，不会再尝试 CUDA
    second = yolo.YoloManager()
    assert second._force_cpu is True
    assert second._worker_env()["GAMEPILOT_YOLO_DEVICE"] == "cpu"

    # 再次出错不覆盖第一次记录的原因
    second._trip_cuda(RuntimeError("second failure"))
    assert yolo._cuda_disabled_reason == "CUDA error: unknown error"


def test_non_gpu_inference_error_does_not_trip(monkeypatch: pytest.MonkeyPatch) -> None:
    manager = yolo.YoloManager()
    manager._device = "cuda"
    monkeypatch.setattr(manager, "_ensure_worker", Mock())
    monkeypatch.setattr(manager, "_ensure_config", Mock(side_effect=RuntimeError("示例参考图读不出来")))
    stop = Mock()
    monkeypatch.setattr(manager, "_stop_worker", stop)
    manager._run(
        image=np.zeros((4, 4, 3), dtype=np.uint8),
        classes=(),
        examples=(),
        conf=0.3,
        iou=0.45,
        imgsz=640,
        tile=False,
        tile_size=640,
        tile_overlap=0.2,
        frame_index=1,
    )
    assert manager._force_cpu is False
    assert yolo._cuda_disabled_reason == ""


def test_spawn_gpu_failure_falls_back_once(monkeypatch: pytest.MonkeyPatch) -> None:
    """启动时 CUDA 初始化失败：只回退一次 CPU，之后 _ensure_worker 不再回到 CUDA。"""
    manager = yolo.YoloManager()
    spawned_envs: list[dict[str, str]] = []

    def fake_spawn() -> None:
        spawned_envs.append(manager._worker_env())
        if not manager._force_cpu:
            raise RuntimeError("CUDA error: unknown error")

    monkeypatch.setattr(manager, "_spawn", fake_spawn)
    monkeypatch.setattr(manager, "_stop_worker", Mock())
    manager._ensure_worker()
    assert manager._force_cpu is True
    assert spawned_envs[-1]["GAMEPILOT_YOLO_DEVICE"] == "cpu"

    # 同一进程的新 manager 直接 CPU 启动，不再先撞一次 CUDA
    later = yolo.YoloManager()
    spawned_envs.clear()
    monkeypatch.setattr(later, "_spawn", lambda: spawned_envs.append(later._worker_env()))
    later._ensure_worker()
    assert spawned_envs == [later._worker_env()]
    assert spawned_envs[0]["GAMEPILOT_YOLO_DEVICE"] == "cpu"


def test_business_error_keeps_loaded_worker(monkeypatch: pytest.MonkeyPatch) -> None:
    """参数/示例等业务错误不能丢弃已加载的 worker（丢弃后下次要冷启动数秒）。"""
    pool = yolo.YoloAssistPool()
    manager = Mock()
    manager._proc = Mock()
    manager._proc.poll.return_value = None  # 进程仍在运行
    monkeypatch.setattr(yolo, "YoloManager", lambda model=None: manager)
    monkeypatch.setattr(yolo.YoloAssistPool, "validate_model", staticmethod(lambda name: (name, ("sig",))))
    with pytest.raises(ValueError, match="先框一个示例"), pool.lease("yoloe-a.pt"):
        raise ValueError("先框一个示例或选择类别")
    manager.shutdown.assert_not_called()
    assert pool._manager is manager


def test_worker_death_drops_loaded_worker(monkeypatch: pytest.MonkeyPatch) -> None:
    pool = yolo.YoloAssistPool()
    manager = Mock()
    manager._proc = Mock()
    manager._proc.poll.return_value = 1  # 进程已退出
    monkeypatch.setattr(yolo, "YoloManager", lambda model=None: manager)
    monkeypatch.setattr(yolo.YoloAssistPool, "validate_model", staticmethod(lambda name: (name, ("sig",))))
    with pytest.raises(RuntimeError, match="YOLO 子进程已关闭"), pool.lease("yoloe-a.pt"):
        raise RuntimeError("YOLO 子进程已关闭")
    manager.shutdown.assert_called_once()
    assert pool._manager is None


def test_breaker_does_not_leak_subprocess_side_effects(monkeypatch: pytest.MonkeyPatch) -> None:
    proc = Mock()
    proc.poll.return_value = None
    monkeypatch.setattr(subprocess, "Popen", lambda *_a, **_k: proc)
    monkeypatch.setattr(yolo, "_read", lambda _s, _t: {"type": "ready", "device": "cpu"})
    manager = yolo.YoloManager()
    manager._trip_cuda(RuntimeError("CUDA error"))
    try:
        manager._spawn()
        assert manager.device == "cpu"
    finally:
        manager._stop_worker()
