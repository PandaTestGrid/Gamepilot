"""依赖方向护栏（CONVENTIONS §1 R1/R2）。

规则是被文档写死的，但此前只靠 code review：

- `core/` **不得** import `rpc/`、`devices/`、`sessions/`（纯逻辑层）；
- `devices/` **不得** import `rpc/`、`sessions/`（设备实现只依赖 core）；
- `sessions/` **不得** import `rpc/`（方向是 rpc → sessions）；
- `core/ports.py` 是端口契约的落点：`devices/base.py` 仍从它重新导出，
  历史 import 路径（`devices.base.Controller` 等）必须保持可用。

用 AST 静态扫描，不 import 被测模块，因此可在任何环境离线跑。
"""

from __future__ import annotations

import ast
from pathlib import Path

ENGINE_PKG = Path(__file__).resolve().parent.parent / "src" / "gamepilot"

# src 前缀 → 禁止 import 的后缀集合
FORBIDDEN: dict[str, tuple[str, ...]] = {
    "gamepilot.core": ("gamepilot.devices", "gamepilot.rpc", "gamepilot.sessions"),
    "gamepilot.devices": ("gamepilot.rpc", "gamepilot.sessions"),
    "gamepilot.sessions": ("gamepilot.rpc",),
}


def _package_of(path: Path) -> str:
    """文件 → 所在模块的 dotted 包名（`__init__.py` 就取包本身）。"""
    rel = path.relative_to(ENGINE_PKG).with_suffix("")
    parts = list(rel.parts)
    if parts[-1] == "__init__":
        parts = parts[:-1]
    return "gamepilot" + ("." + ".".join(parts) if parts else "")


def _imported_modules(path: Path) -> set[str]:
    """解析一个文件里所有解析到绝对模块名的 import（含相对 import）。"""
    tree = ast.parse(path.read_text(encoding="utf-8"))
    package = _package_of(path)
    base = package if path.name == "__init__.py" else package.rpartition(".")[0]
    found: set[str] = set()
    for node in ast.walk(tree):
        if isinstance(node, ast.Import):
            for alias in node.names:
                if alias.name == "gamepilot" or alias.name.startswith("gamepilot."):
                    found.add(alias.name)
        elif isinstance(node, ast.ImportFrom):
            if node.level == 0:
                module = node.module or ""
                if module == "gamepilot" or module.startswith("gamepilot."):
                    found.add(module)
                continue
            parts = base.split(".")
            # level=1 表示当前包；之后每个 level 再上一层
            for _ in range(node.level - 1):
                parts = parts[:-1]
            if node.module:
                parts = [*parts, *node.module.split(".")]
            found.add(".".join(parts))
    return {module for module in found if module.startswith("gamepilot")}


def _source_files() -> list[Path]:
    return sorted(ENGINE_PKG.rglob("*.py"))


def test_import_direction_rules() -> None:
    violations: list[str] = []
    for path in _source_files():
        package = _package_of(path)
        for prefix, banned in FORBIDDEN.items():
            if package != prefix and not package.startswith(prefix + "."):
                continue
            for module in sorted(_imported_modules(path)):
                if any(module == item or module.startswith(item + ".") for item in banned):
                    rel = path.relative_to(ENGINE_PKG)
                    violations.append(f"{rel}: {package} -> {module}")
    assert not violations, "依赖方向违反 CONVENTIONS §1：\n" + "\n".join(violations)


def test_core_does_not_import_platform_layers() -> None:
    """单独一条更直白的断言，报错信息更友好（R1 曾经真的被违反过）。"""
    offenders = [
        (path.name, module)
        for path in _source_files()
        if _package_of(path).startswith("gamepilot.core.")
        for module in _imported_modules(path)
        if module.startswith(("gamepilot.devices", "gamepilot.rpc", "gamepilot.sessions"))
    ]
    assert not offenders, f"core/ 不得依赖 devices/rpc/sessions：{offenders}"


def test_devices_base_reexports_core_ports() -> None:
    """历史 import 路径必须继续可用（devices/base.py 从 core/ports.py 重新导出）。"""
    from gamepilot.core.ports import ACTION_KEYS, SUPPORTED_KEYS, Controller
    from gamepilot.devices import base

    assert base.Controller is Controller
    assert base.ACTION_KEYS is ACTION_KEYS
    assert base.SUPPORTED_KEYS is SUPPORTED_KEYS
