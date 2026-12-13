"""Installed local-model workflow integration, with no HTTP or model imports."""

from __future__ import annotations

import json
import threading
import time

import pytest

from gamepilot.core import local_inference
from gamepilot.core.flow.flow_model import validate_flow
from gamepilot.core.local_inference import validate_params
from tests.flow.test_flow_engine import Harness, step


def params(**overrides):
    return {"component": "test-model", "input": "{}", "output": "answer", "timeout_ms": 1000, **overrides}


@pytest.fixture
def manager(monkeypatch):
    class FakeManager:
        def __init__(self):
            self.calls = []
            self.wait = False
            self.gate = threading.Event()
            self.entered = threading.Event()

        def infer(self, component, payload, timeout_ms, cancelled):
            self.calls.append((component, payload))
            self.entered.set()
            if self.wait:
                while not self.gate.wait(.005):
                    if cancelled.is_set():
                        raise RuntimeError("cancelled")
            return {"result": {"action": [3, 3]}, "model": component}

    instance = FakeManager()
    monkeypatch.setattr(local_inference, "MODEL_COMPONENTS", instance)
    return instance


@pytest.mark.parametrize("override", [
    {"url": "http://127.0.0.1:8766/v1/infer"}, {"component": "../bad"},
    {"component": ""}, {"output": ""}, {"input": "[]"}, {"input": "bad"},
    {"timeout_ms": True}, {"timeout_ms": 0},
])
def test_invalid_configuration(override):
    with pytest.raises(ValueError):
        validate_params(params(**override))
    with pytest.raises(ValueError):
        validate_flow({"steps": [step("start", "manual"), step("infer", "inference", **params(**override))]}, set())


def finish(h):
    for _ in range(100):
        h.tick()
        if h.engine.result != "running":
            break
        time.sleep(.005)


def test_workflow_variable_resolution(tmp_path, manager):
    h = Harness([step("start", "manual"), step("infer", "inference",
                **params(input='{"number":{"$var":"count"}}'))], tmp_path)
    h.engine.variables.set("count", 7)
    finish(h)
    assert h.engine.result == "success"
    assert manager.calls == [("test-model", {"number": 7})]
    assert json.loads(h.engine.variables.get("answer"))["result"]["action"] == [3, 3]
    assert not h.controller.calls


def test_cancel_nonblocking_and_no_late_write(tmp_path, manager):
    manager.wait = True
    h = Harness([step("start", "manual"), step("infer", "inference", **params())], tmp_path)
    start = time.monotonic()
    h.tick(3)
    assert time.monotonic() - start < .3
    job = h.engine._inference_job[1]
    assert manager.entered.wait(1)
    h.engine.request_stop()
    h.tick()
    assert job.done.wait(2)
    assert h.engine.variables.get("answer") is None
    assert h.engine.result == "cancelled"


def test_timeout_cancelled(tmp_path, manager):
    manager.wait = True
    h = Harness([step("start", "manual"), step("infer", "inference", **params(timeout_ms=100))], tmp_path)
    h.tick()
    time.sleep(.12)
    h.tick()
    assert h.engine.result == "failure"
    assert h.engine.variables.get("answer") is None


def test_pause_and_resume_reissues(tmp_path, manager):
    h = Harness([step("start", "manual"), step("infer", "inference", **params())], tmp_path)
    h.tick()
    assert h.engine._inference_job[1].done.wait(2)
    h.engine.pause_execution()
    assert h.engine._inference_job is None
    assert h.engine.variables.get("answer") is None
    h.engine.resume()
    finish(h)
    assert h.engine.result == "success"
    assert len(manager.calls) == 2


def test_numeric_output_variable_fails_before_launch(tmp_path, manager):
    h = Harness([step("start", "manual"), step("infer", "inference", **params())], tmp_path)
    h.engine.variables.set("answer", 1)
    h.tick()
    assert h.engine.result == "failure"
    assert not manager.calls
