"""Third-party progress output must never become a pickle frame header."""

import io
import subprocess
import sys

import pytest

from gamepilot.core.worker_ipc import read_message_blocking, write_message


def test_python_and_native_stdout_do_not_corrupt_worker_protocol():
    script = r"""
import os
from gamepilot.core.worker_process import protocol_output
from gamepilot.core.worker_ipc import write_message
with protocol_output() as output:
    print("loading model", flush=True)
    os.write(1, b"\r\x1b[Kprogress 100%")
    with protocol_output() as nested:
        assert nested is output
        write_message(nested, {"type": "ready"})
    print("inference progress", flush=True)
    write_message(output, {"type": "result", "ok": True})
"""
    result = subprocess.run([sys.executable, "-c", script], capture_output=True, check=True)
    stream = io.BytesIO(result.stdout)
    assert read_message_blocking(stream) == {"type": "ready"}
    assert read_message_blocking(stream) == {"type": "result", "ok": True}
    assert stream.read() == b""
    assert b"loading model" in result.stderr
    assert b"\r\x1b[Kprogress" in result.stderr
    assert b"inference progress" in result.stderr


@pytest.mark.parametrize("worker", ["ocr", "yolo"])
def test_worker_entry_isolates_import_initialization_and_inference_noise(worker):
    # Intercept actual imports in a real child, not just monkeypatch _run after
    # imports have already occurred. No heavy models/downloads are needed.
    script = r"""
import importlib.abc, importlib.util, os, sys, types
worker = sys.argv[1]
class NoisyImport(importlib.abc.MetaPathFinder, importlib.abc.Loader):
    def find_spec(self, fullname, path=None, target=None):
        if fullname in ("gamepilot.core.ocr", "gamepilot.core.yolo.yolo_infer"):
            return importlib.util.spec_from_loader(fullname, self)
    def create_module(self, spec):
        return None
    def exec_module(self, module):
        print("import progress", flush=True)
        os.write(1, b"\r\x1b[Kimport native")
        class Engine:
            device = "cpu"
            names = ["target"]
            model_type = "prompt"
            def __init__(self):
                print("init progress", flush=True)
                os.write(1, b"\r\x1b[Kinit native")
            def _recognize_full(self, *args):
                print("infer progress", flush=True)
                os.write(1, b"\r\x1b[Kinfer native")
                return []
            def infer(self, *args, **kwargs):
                return self._recognize_full()
        module.OcrManager = Engine
        module.Detector = Engine
        module.resolve_model_dir = lambda: None
        module._make_rapidocr = lambda path: Engine()
sys.meta_path.insert(0, NoisyImport())
# Importing entry modules in the engine is harmless: the helper must not
# redirect until main is explicitly entered in the isolated worker process.
from gamepilot.core import worker_process
assert worker_process._protocol_stream is None
entry = __import__(
    {"ocr": "gamepilot.core.ocr_worker", "yolo": "gamepilot.core.yolo.yolo_worker"}[worker],
    fromlist=["main"],
)
assert worker_process._protocol_stream is None
raise SystemExit(entry.main())
"""
    jobs = io.BytesIO()
    write_message(jobs, {"type": "infer", "image": None, "width": 1, "height": 1})
    write_message(jobs, None)
    result = subprocess.run(
        [sys.executable, "-c", script, worker],
        input=jobs.getvalue(),
        capture_output=True,
        check=True,
        timeout=30,
    )
    stream = io.BytesIO(result.stdout)
    assert read_message_blocking(stream)["type"] == "ready"
    assert read_message_blocking(stream)["type"] == "result"
    assert stream.read() == b""
    for phase in (b"import", b"init", b"infer"):
        assert phase + b" progress" in result.stderr
        assert b"\r\x1b[K" + phase + b" native" in result.stderr
