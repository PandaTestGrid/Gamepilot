"""Keep the scoped backend RPC constants, decorators and public docs aligned."""

from pathlib import Path
from types import SimpleNamespace

from gamepilot.protocol import METHOD_DEVICE_APPS, METHOD_DEVICE_SHOW_TOUCHES_GET, METHOD_DEVICE_SHOW_TOUCHES_SET
from gamepilot.rpc.android_virtual_display import register


def test_app_settings_methods_registered_and_documented():
    handlers = {}
    register(SimpleNamespace(method=lambda name: lambda fn: handlers.setdefault(name, fn)), object())
    document = (Path(__file__).resolve().parents[3] / "docs" / "rpc.md").read_text(encoding="utf-8")
    for method in (METHOD_DEVICE_APPS, METHOD_DEVICE_SHOW_TOUCHES_GET, METHOD_DEVICE_SHOW_TOUCHES_SET):
        assert method in handlers
        assert f"`{method}`" in document
