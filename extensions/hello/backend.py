"""Minimal GamePilot extension using the open runtime SDK."""

from __future__ import annotations

from gamepilot_extension import Extension

ext = Extension()


@ext.command("devices")
def list_devices(ctx, args):
    return {"devices": ctx.devices()}


@ext.view("main")
def main_view(ctx, state):
    devices = ctx.devices()
    items = [{"text": str(device.get("name") or device["id"]), "detail": str(device["id"])} for device in devices]
    return {
        "ui": {
            "type": "stack",
            "children": [
                {"type": "text", "text": f"已连接设备：{len(devices)}"},
                {"type": "list", "items": items} if items else {"type": "text", "text": "没有已连接设备", "muted": True},
                {"type": "button", "label": "刷新", "action": "refresh"},
            ],
        },
        "state": state,
    }


@ext.view_action("main")
def main_action(ctx, action, values, state):
    return state


@ext.rpc("ping")
def ping(ctx, params):
    return {"pong": True}


if __name__ == "__main__":
    ext.run()
