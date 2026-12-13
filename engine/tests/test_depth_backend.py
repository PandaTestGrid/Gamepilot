"""Strict CPU/GPU selection, session lifetime and isolated RPC propagation."""
from __future__ import annotations

import io
import json
import os
from types import SimpleNamespace
from unittest.mock import Mock

import pytest

from gamepilot.core import depth_estimate, depth_worker
from gamepilot.rpc.stdio import RpcServer
from tests.test_depth_estimate import FakeSession, add_model, image_url


def runtime(monkeypatch: pytest.MonkeyPatch, available: list[str], actual: list[str]):
    options = Mock()
    session = Mock()
    session.get_providers.return_value = actual
    ort = SimpleNamespace(SessionOptions=Mock(return_value=options),
        ExecutionMode=SimpleNamespace(ORT_SEQUENTIAL="sequential"),
        get_available_providers=Mock(return_value=available), InferenceSession=Mock(return_value=session))
    monkeypatch.setattr(depth_estimate.importlib, "import_module", lambda name: ort)
    return ort, options, session


@pytest.mark.parametrize("available,expected", [
    (["CUDAExecutionProvider", "DmlExecutionProvider", "CPUExecutionProvider"], "CUDAExecutionProvider"),
    (["DmlExecutionProvider", "CPUExecutionProvider"], "DmlExecutionProvider"),
])
def test_gpu_provider_strict(monkeypatch: pytest.MonkeyPatch, available: list[str], expected: str) -> None:
    ort, options, session = runtime(monkeypatch, available, [expected, "CPUExecutionProvider"])
    assert depth_estimate._load_session("gpu.onnx", "gpu") is session
    ort.InferenceSession.assert_called_once_with("gpu.onnx", sess_options=options, providers=[expected, "CPUExecutionProvider"])
    session.disable_fallback.assert_called_once_with()
    if expected == "DmlExecutionProvider":
        assert options.enable_mem_pattern is False


def test_gpu_unavailable_is_explicit(monkeypatch: pytest.MonkeyPatch) -> None:
    ort, _, _ = runtime(monkeypatch, ["CPUExecutionProvider"], [])
    with pytest.raises(RuntimeError, match=r"GPU.*不可用"):
        depth_estimate._load_session("gpu.onnx", "gpu")
    ort.InferenceSession.assert_not_called()


def test_gpu_rejects_silent_ort_cpu_fallback(monkeypatch: pytest.MonkeyPatch) -> None:
    runtime(monkeypatch, ["CUDAExecutionProvider", "CPUExecutionProvider"], ["CPUExecutionProvider"])
    with pytest.raises(RuntimeError, match="不允许回退 CPU"):
        depth_estimate._load_session("gpu.onnx", "gpu")


@pytest.mark.parametrize("backend", [None, True, "cuda", "GPU", [], 1])
def test_invalid_backend_rejected_before_decode_or_spawn(monkeypatch: pytest.MonkeyPatch, backend) -> None:
    spawn = Mock()
    monkeypatch.setattr(depth_worker.subprocess, "Popen", spawn)
    with pytest.raises(ValueError, match="backend"):
        depth_estimate.estimate("invalid", backend=backend)
    with pytest.raises(ValueError, match="backend"):
        depth_worker.DepthWorker().estimate("invalid", backend=backend)
    spawn.assert_not_called()


def test_gpu_full_model_and_result_labels(tmp_path, monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv(depth_estimate.MODEL_DIR_ENV, str(tmp_path / "models"))
    monkeypatch.setattr(depth_estimate, "_SESSIONS", {})
    add_model(tmp_path, "depth-anything-v2-small.onnx")
    add_model(tmp_path, "depth-anything-v2-small-int8.onnx")
    cpu = FakeSession(["b", 3, "h", "w"])
    gpu = FakeSession(["b", 3, "h", "w"])
    gpu.get_providers = lambda: ["DmlExecutionProvider", "CPUExecutionProvider"]
    load = Mock(side_effect=[cpu, gpu, cpu])
    monkeypatch.setattr(depth_estimate, "_load_session", load)
    first = depth_estimate.estimate(image_url(), input_size=280)
    assert (first["backend"], first["provider"], first["model"]) == ("cpu", "CPUExecutionProvider", "depth-anything-v2-small-int8.onnx")
    second = depth_estimate.estimate(image_url(), input_size=280, backend="gpu")
    assert (second["backend"], second["provider"], second["model"]) == ("gpu", "DmlExecutionProvider", "depth-anything-v2-small.onnx")
    assert len(depth_estimate._SESSIONS) == 1
    assert next(iter(depth_estimate._SESSIONS))[0] == "gpu"
    depth_estimate.estimate(image_url(), input_size=280, backend="gpu")
    assert load.call_count == 2
    depth_estimate.estimate(image_url(), input_size=280)
    assert load.call_count == 3
    assert len(load.call_args_list[0].args) == 1


def test_gpu_does_not_auto_pick_only_quantized_model(tmp_path, monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv(depth_estimate.MODEL_DIR_ENV, str(tmp_path / "models"))
    add_model(tmp_path, "depth-anything-v2-small-int8.onnx")
    with pytest.raises(RuntimeError, match="未量化"):
        depth_estimate.estimate(image_url(), backend="gpu")


def test_worker_runtime_path_is_child_only(monkeypatch: pytest.MonkeyPatch, tmp_path) -> None:
    monkeypatch.setenv("GAMEPILOT_DEPTH_RUNTIME_DIR", str(tmp_path))
    monkeypatch.setenv("PYTHONPATH", "original")
    process = Mock()
    process.poll.return_value = None
    spawn = Mock(return_value=process)
    monkeypatch.setattr(depth_worker.subprocess, "Popen", spawn)
    worker = depth_worker.DepthWorker()
    worker._start()
    child = spawn.call_args.kwargs["env"]
    assert child["PYTHONPATH"] == str(tmp_path) + os.pathsep + "original"
    assert os.environ["PYTHONPATH"] == "original"
    worker.close()


def test_worker_gpu_wire(monkeypatch: pytest.MonkeyPatch) -> None:
    process = Mock()
    process.poll.return_value = None
    process.stdin = io.StringIO()
    process.stdout = io.StringIO('{"id":1,"result":{"backend":"gpu"}}\n')
    monkeypatch.setattr(depth_worker.subprocess, "Popen", Mock(return_value=process))
    worker = depth_worker.DepthWorker()
    assert worker.estimate("image", backend="gpu") == {"backend": "gpu"}
    assert json.loads(process.stdin.getvalue())["backend"] == "gpu"
    worker.close()


@pytest.mark.parametrize("backend", ["gpu", "cpu", "invalid", None])
def test_rpc_backend_routing(monkeypatch: pytest.MonkeyPatch, backend) -> None:
    estimate = Mock(return_value={"ok": True})
    monkeypatch.setattr(depth_worker, "estimate_isolated", estimate)
    output = io.StringIO()
    server = RpcServer(io.StringIO(), output)
    server.handle_line(json.dumps({"jsonrpc": "2.0", "id": 1, "method": "depth.estimate", "params": {"image": "image", "backend": backend}}))
    reply = json.loads(output.getvalue())
    if backend not in ("cpu", "gpu"):
        assert "error" in reply
        estimate.assert_not_called()
    else:
        assert reply["result"] == {"ok": True}
        expected = {"model": None, "max_width": 320, "input_size": None}
        if backend == "gpu":
            expected["backend"] = "gpu"
        estimate.assert_called_once_with("image", **expected)
