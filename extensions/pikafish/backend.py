"""Pikafish web UI host proxy."""

from __future__ import annotations

import time
from pathlib import Path

from gamepilot_extension import Extension

COMPONENT = "pikafish-uci"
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
    if method == "model.infer":
        ensure_component(ctx)
        return ctx.call("model.infer", {**data, "component": COMPONENT})
    return ctx.call(method, data)


if __name__ == "__main__":
    ext.run()
