"""训练宿主兼容性回归：有缺陷的旧组件 + 打包态 fallback 路径。"""

from pathlib import Path

import pytest

from gamepilot.core.training import training_jobs as jobs


def _touch(path: Path) -> Path:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.touch()
    return path


def test_known_broken_component_uses_installed_trainer(monkeypatch, tmp_path):
    worker = _touch(tmp_path / "worker.exe")
    python = _touch(tmp_path / "python.exe")
    entry = _touch(tmp_path / "entry.py")
    monkeypatch.setattr(jobs.yolo_component, "worker_exe", lambda: worker)
    monkeypatch.setattr(
        jobs.yolo_component, "status", lambda: {"manifest": {"version": "0.2.1-stdout-fix", "capabilities": ["train"]}}
    )
    monkeypatch.setattr(jobs, "trainer_entry_path", lambda: entry)
    launch = jobs.build_launch("job.json", env={jobs.TRAINER_PYTHON_ENV: str(python)})
    assert launch.command == [str(python), str(entry), "--job", "job.json"]


def test_broken_component_without_trainer_reports_actionable_error(monkeypatch, tmp_path):
    """不能把组件的 argparse 报错当训练失败甩给用户；没有宿主时应给出中文修复指引。"""
    worker = _touch(tmp_path / "worker.exe")
    monkeypatch.setattr(jobs.yolo_component, "worker_exe", lambda: worker)
    monkeypatch.setattr(
        jobs.yolo_component, "status", lambda: {"manifest": {"version": "0.2.1-stdout-fix", "capabilities": ["train"]}}
    )
    monkeypatch.setattr(jobs, "default_trainer_python", lambda _environ=None: None)
    with pytest.raises(RuntimeError, match="需要可训练环境"):
        jobs.build_launch("job.json", env={})


def test_new_component_keeps_native_training_host(monkeypatch, tmp_path):
    worker = _touch(tmp_path / "worker.exe")
    python = _touch(tmp_path / "python.exe")
    entry = _touch(tmp_path / "entry.py")
    monkeypatch.setattr(jobs.yolo_component, "worker_exe", lambda: worker)
    monkeypatch.setattr(
        jobs.yolo_component, "status", lambda: {"manifest": {"version": "0.3.0", "capabilities": ["train"]}}
    )
    monkeypatch.setattr(jobs, "trainer_entry_path", lambda: entry)
    launch = jobs.build_launch("job.json", env={jobs.TRAINER_PYTHON_ENV: str(python)})
    assert launch.command == [str(worker), "--train", "--job", "job.json"]


def test_frozen_sidecar_uses_bundled_trainer_entry_and_source(monkeypatch, tmp_path):
    """安装包没有 engine/src：入口与源码必须从 sidecar 的 _MEIPASS 里取。"""
    bundle = tmp_path / "_MEI123"
    entry = _touch(bundle / "packaging" / "yolo_train_entry.py")
    source = bundle / "trainer-src"
    _touch(source / "gamepilot" / "__init__.py")
    python = _touch(tmp_path / "python.exe")
    worker = _touch(tmp_path / "worker.exe")
    monkeypatch.setattr(jobs.sys, "_MEIPASS", str(bundle), raising=False)
    monkeypatch.setattr(jobs.yolo_component, "worker_exe", lambda: worker)
    monkeypatch.setattr(
        jobs.yolo_component, "status", lambda: {"manifest": {"version": "0.2.1-stdout-fix", "capabilities": ["train"]}}
    )
    assert jobs.trainer_entry_path() == entry
    assert jobs.trainer_engine_src() == source
    launch = jobs.build_launch("job.json", env={jobs.TRAINER_PYTHON_ENV: str(python)})
    assert launch.command == [str(python), str(entry), "--job", "job.json"]
    assert launch.env[jobs.ENGINE_SRC_ENV] == str(source)
