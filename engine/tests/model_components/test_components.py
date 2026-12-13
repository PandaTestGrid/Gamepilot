from __future__ import annotations

import hashlib
import json
import stat
import sys
import threading
import time
import zipfile
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

import pytest

from gamepilot.core.model_components import ModelComponents, archive
from gamepilot.core.model_components import manager as manager_module
from gamepilot.core.model_components.worker import Worker

WORKER = """import json,sys,os,time
for line in sys.stdin:
 r=json.loads(line)
 p=r['input']
 if p.get('crash'): os._exit(7)
 if p.get('spawn'):
  import subprocess
  child=subprocess.Popen([sys.executable,'-c','import time;time.sleep(60)'])
  p['child']=child.pid
 if p.get('bad_id'):
  print(json.dumps({'id':r['id']+1,'result':{}}),flush=True); continue
 if p.get('stderr'): sys.stderr.write('x'*200000); sys.stderr.flush()
 if p.get('sleep'): time.sleep(p['sleep'])
 if p.get('oversize'): print('x'*1100000,flush=True); continue
 print(json.dumps({'id':r['id'],'result':{'ok':True,'pid':os.getpid(),'input':p}}),flush=True)
"""


def make_zip(tmp_path, *, changes=None, files=None, version="1.0"):
    payload = {"worker.py": WORKER.encode(), "runtime/python.exe": b"fake-python", "models/model.bin": b"model"}
    if files:
        payload.update(files)
    manifest = {
        "schemaVersion": 1,
        "id": "echo",
        "name": "Echo",
        "version": version,
        "platform": "win32",
        "arch": "x86_64",
        "runtime": "python-stdio",
        "entry": "worker.py",
        "python": "runtime/python.exe",
        "models": [{"id": "echo-model", "name": "Echo model"}],
        "checksums": {name: hashlib.sha256(content).hexdigest() for name, content in payload.items()},
    }
    manifest.update(changes or {})
    path = tmp_path / f"package-{version}.zip"
    with zipfile.ZipFile(path, "w") as z:
        for name, content in payload.items():
            z.writestr(name, content)
        z.writestr("manifest.json", json.dumps(manifest))
    return path


@pytest.fixture
def manager(tmp_path, monkeypatch):
    # Real stdio process, small ZIP: do not bundle a second Python distribution.
    original = Worker.__init__

    def init(self, package, manifest):
        manifest = dict(manifest, python=sys.executable)
        original(self, package, manifest)

    monkeypatch.setattr(Worker, "__init__", init)
    monkeypatch.setattr(manager_module.platform, "machine", lambda: "AMD64")
    # Only install policy is patched on non-Windows; transport still uses actual os.name.
    monkeypatch.setattr(manager_module.sys, "platform", "win32")
    manager = ModelComponents(tmp_path / "installed")
    yield manager
    manager.shutdown()


def test_install_list_reuse_stop(manager, tmp_path):
    events = []
    result = manager.install(make_zip(tmp_path), events.append)
    assert result["version"] == "1.0"
    assert [event["progress"] for event in events] == [0, 100]
    assert events[-1]["state"] == "ready"
    listing = manager.list()
    assert len(listing["components"]) == 1
    assert listing["components"][0]["sizeBytes"] > 0
    assert not listing["components"][0]["running"]
    first = manager.infer("echo", {"stderr": True})
    second = manager.infer("echo", {"value": "你好"})
    assert first["pid"] == second["pid"]
    assert second["input"]["value"] == "你好"
    assert manager.list()["components"][0]["running"]
    worker = manager._states["echo"].worker
    manager.stop("echo")
    assert worker.process.poll() is not None
    assert manager.infer("echo", {})["pid"] != first["pid"]


@pytest.mark.parametrize(
    "path",
    ["../escape", "/escape", "C:/escape", "foo\\bar", "foo/../bad", "AUX.txt", "foo./bar", "runtime/python.exe:ads"],
)
def test_traversal_rejected(manager, tmp_path, path):
    with pytest.raises(ValueError):
        manager.install(make_zip(tmp_path, files={path: b"evil"}))
    assert not list(manager.root.glob(".staging-*"))
    assert manager.list()["components"] == []


@pytest.mark.parametrize(
    "changes",
    [
        {"schemaVersion": True},
        {"schemaVersion": 2},
        {"id": "../escape"},
        {"runtime": "http"},
        {"arch": "arm64"},
        {"entry": "missing"},
        {"extra": 1},
        {"models": []},
        {"models": ["models/model.bin"]},
        {"models": [{"id": "good", "name": "Good", "extra": 1}]},
        {"models": [{"id": "bad/id", "name": "Bad"}]},
        {"models": [{"id": "good", "name": ""}]},
        {"models": [{"id": "good", "name": "One"}, {"id": "good", "name": "Two"}]},
        {"id": "Echo"},
        {"version": "current.json"},
        {"checksums": {}},
    ],
)
def test_bad_manifest(manager, tmp_path, changes):
    with pytest.raises(ValueError):
        manager.install(make_zip(tmp_path, changes=changes))


def test_hash_mismatch_preserves_install(manager, tmp_path):
    manager.install(make_zip(tmp_path))
    with pytest.raises(ValueError, match="Checksum mismatch"):
        manager.install(
            make_zip(
                tmp_path,
                changes={
                    "checksums": {
                        "worker.py": "0" * 64,
                        "runtime/python.exe": hashlib.sha256(b"fake-python").hexdigest(),
                        "models/model.bin": hashlib.sha256(b"model").hexdigest(),
                    }
                },
            )
        )
    assert manager.infer("echo", {})["ok"]


def test_atomic_metadata_failure_rolls_back(manager, tmp_path, monkeypatch):
    manager.install(make_zip(tmp_path))
    old = (manager.root / "echo" / "1.0" / "worker.py").read_bytes()
    original = Path.replace

    def replace(self, target):
        if self.name.startswith(".current-"):
            raise OSError("simulated metadata failure")
        return original(self, target)

    monkeypatch.setattr(Path, "replace", replace)
    with pytest.raises(OSError, match="simulated"):
        manager.install(make_zip(tmp_path, files={"worker.py": b"changed"}))
    assert (manager.root / "echo" / "1.0" / "worker.py").read_bytes() == old
    assert manager.infer("echo", {})["ok"]
    assert not list((manager.root / "echo").glob(".backup-*"))


def test_zip_links_and_limits(manager, tmp_path, monkeypatch):
    source = make_zip(tmp_path)
    with zipfile.ZipFile(source, "a") as z:
        link = zipfile.ZipInfo("link")
        link.create_system = 3
        link.external_attr = (stat.S_IFLNK | 0o777) << 16
        z.writestr(link, "worker.py")
    with pytest.raises(ValueError, match="links"):
        manager.install(source)
    monkeypatch.setattr(archive, "MAX_FILES", 2)
    with pytest.raises(ValueError, match="Too many"):
        manager.install(make_zip(tmp_path))
    monkeypatch.setattr(archive, "MAX_FILES", 100)
    monkeypatch.setattr(archive, "MAX_TOTAL_BYTES", 5)
    with pytest.raises(ValueError, match="too large"):
        manager.install(make_zip(tmp_path))


def test_timeout_cancel_crash_and_size(manager, tmp_path):
    manager.install(make_zip(tmp_path))
    for payload, match in [
        ({"sleep": 2}, "timed out"),
        ({"crash": True}, "exited"),
        ({"oversize": True}, "exceeds"),
        ({"bad_id": True}, "response id"),
    ]:
        with pytest.raises((RuntimeError, TimeoutError), match=match):
            manager.infer("echo", payload, timeout_ms=200 if "sleep" in payload else 3000)
        assert manager._states["echo"].worker.process.poll() is not None
    with pytest.raises(ValueError, match="request exceeds"):
        manager.infer("echo", {"value": "x" * (1024 * 1024)})
    cancel = threading.Event()
    with ThreadPoolExecutor() as pool:
        future = pool.submit(manager.infer, "echo", {"sleep": 5}, 10000, cancel)
        time.sleep(0.15)
        cancel.set()
        with pytest.raises(RuntimeError, match="cancelled"):
            future.result(timeout=5)
    assert manager._states["echo"].worker.process.poll() is not None
    assert manager.infer("echo", {})["ok"]


def test_waiting_lock_cancellable_and_remove_active(manager, tmp_path):
    manager.install(make_zip(tmp_path))
    manager.infer("echo", {})
    worker = manager._states["echo"].worker
    cancel = threading.Event()
    with ThreadPoolExecutor() as pool:
        active = pool.submit(manager.infer, "echo", {"sleep": 10}, 15000)
        time.sleep(0.1)
        queued = pool.submit(manager.infer, "echo", {}, 15000, cancel)
        cancel.set()
        with pytest.raises(RuntimeError, match="cancelled"):
            queued.result(timeout=3)
        manager.remove("echo")
        with pytest.raises(RuntimeError):
            active.result(timeout=3)
    assert worker.process.poll() is not None
    assert manager.list()["components"] == []
    assert not (manager.root / "echo").exists()


def test_no_http_and_shutdown(manager):
    with pytest.raises(ValueError, match="no HTTP"):
        manager.install("https://example.test/package.zip")
    manager.shutdown()
    with pytest.raises(RuntimeError, match="stopped"):
        manager.infer("echo", {})


def test_darwin_component_installs_and_restores_exec_bits(tmp_path, monkeypatch):
    """macOS 组件：manifest 平台校验放行，解压后解释器/Mach-O 必须可执行。"""
    monkeypatch.setattr(manager_module.sys, "platform", "darwin")
    monkeypatch.setattr(manager_module.platform, "machine", lambda: "arm64")
    monkeypatch.setattr(Worker, "__init__", lambda self, package, manifest: None)
    macho = b"\xcf\xfa\xed\xfe" + b"\x00" * 12
    package = make_zip(
        tmp_path,
        changes={"platform": "darwin", "arch": "arm64", "python": "runtime/bin/python3"},
        files={"runtime/bin/python3": macho},
    )
    manager = ModelComponents(tmp_path / "installed")
    try:
        manager.install(package)
        installed = manager.root / "echo" / "1.0" / "runtime" / "bin" / "python3"
        assert installed.stat().st_mode & 0o111, "Mach-O 解释器必须有可执行位"
    finally:
        manager.shutdown()


def test_component_for_another_platform_is_rejected(manager, tmp_path):
    """Windows 宿主机安装 darwin 组件：报清楚的平台不匹配，而不是启动后才失败。"""
    package = make_zip(
        tmp_path,
        changes={"platform": "darwin", "arch": "arm64", "python": "runtime/bin/python3"},
        files={"runtime/bin/python3": b"\xcf\xfa\xed\xfe" + b"\x00" * 12},
    )
    with pytest.raises(ValueError, match="仅支持 darwin/arm64"):
        manager.install(package)
    assert manager.list()["components"] == []
