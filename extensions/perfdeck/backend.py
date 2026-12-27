"""PerfDeck web UI host proxy."""

from __future__ import annotations

import time
from pathlib import Path

from gamepilot_extension import Extension

COMPONENT = "perfdeck-collector"
ext = Extension()
ready = False


def ensure_component(ctx):
    global ready
    if ready:
        return
    listed = ctx.engine("modelComponent.list", {})
    if any(item.get("id") == COMPONENT for item in listed.get("components", [])):
        ready = True
        return
    ctx.engine("modelComponent.install", {"source": str(Path(ctx.package_dir) / "component.zip")})
    deadline = time.time() + 90
    while time.time() < deadline:
        listed = ctx.engine("modelComponent.list", {})
        if any(item.get("id") == COMPONENT for item in listed.get("components", [])):
            ready = True
            return
        time.sleep(0.2)
    raise RuntimeError(f"模型组件安装超时: {COMPONENT}")


@ext.rpc("invoke")
def invoke(ctx, params):
    method = params.get("method")
    data = dict(params.get("params") or {})
    if method == "storage.get":
        return ctx.call("storage.get", {"key": "config"})
    if method == "storage.set":
        ctx.call("storage.set", {"key": "config", "value": data.get("value")})
        return {"saved": True}
    if isinstance(method, str) and method.startswith("perf."):
        ensure_component(ctx)
        try:
            return _perf(ctx, method, data)
        except Exception as exc:
            if method != "perf.start" or "已有采集会话在运行" not in str(exc):
                raise
            _stop_active(ctx)
            return _perf(ctx, method, data)
    return ctx.call(method, data)


def _perf(ctx, method, data):
    return ctx.call("perf.call", {"component": COMPONENT, "method": method, "params": data})


def _stop_active(ctx):
    info = _perf(ctx, "perf.capabilities", {})
    session_id = info.get("activeSession")
    if not session_id:
        return
    stopped = _perf(ctx, "perf.stop", {"sessionId": session_id})
    job_id = stopped.get("jobId") if isinstance(stopped, dict) else None
    if not job_id:
        return
    deadline = time.time() + 20
    while time.time() < deadline:
        job = _perf(ctx, "perf.job", {"jobId": job_id})
        state = job.get("state") if isinstance(job, dict) else None
        if state in {"done", "failed", "cancelled"}:
            return
        time.sleep(0.2)


if __name__ == "__main__":
    ext.run()
