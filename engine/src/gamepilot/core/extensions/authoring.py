"""Create and install a Python GamePilot extension from command and view handlers."""

from __future__ import annotations

import hashlib
import json
import re
import tempfile
import textwrap
import zipfile
from pathlib import Path
from typing import TYPE_CHECKING, Any

from .archive import parse_manifest

if TYPE_CHECKING:
    from .manager import Extensions

_ID = re.compile(r"[a-z0-9][a-z0-9._-]{0,63}")
_VERSION = re.compile(r"[0-9]+\.[0-9]+\.[0-9]+")
_PLATFORMS = ["windows-x64", "macos-arm64", "macos-x64", "linux-x64"]
_MAX_COMMANDS = 16
_MAX_CODE_CHARS = 50_000


def _ident(value: Any, label: str) -> str:
    if not isinstance(value, str) or not _ID.fullmatch(value):
        raise ValueError(f"{label} 必须匹配 [a-z0-9][a-z0-9._-]{{0,63}}")
    return value


def _text(value: Any, label: str, limit: int, *, required: bool = True) -> str:
    if value is None and not required:
        return ""
    if not isinstance(value, str) or (required and not value.strip()) or len(value) > limit:
        raise ValueError(f"{label} 必须是 1 到 {limit} 个字符的文本")
    return value.strip() if label != "code" else value


def _append_handler(lines: list[str], decorator: str, signature: str, code: str) -> None:
    body = textwrap.dedent(code).strip("\n")
    if not body.strip():
        raise ValueError(f"{signature} 的 Python 函数体不能为空")
    lines.extend(["", decorator, f"def {signature}:"])
    lines.extend(f"    {line}" if line.strip() else "" for line in body.splitlines())


def _python_source(commands: list[dict[str, str]], view: dict[str, str] | None) -> str:
    lines = [
        '"""AI-authored GamePilot plugin."""',
        "from __future__ import annotations",
        "",
        "from gamepilot_extension import Extension",
        "",
        "ext = Extension()",
        "",
    ]
    for index, command in enumerate(commands):
        _append_handler(lines, f"@ext.command({command['id']!r})", f"command_{index}(ctx, args)", command["code"])
    if view is not None:
        lookup = ", ".join(f"{command['id']!r}: command_{index}" for index, command in enumerate(commands))
        lines.extend(["", "def run_command(ctx, command, args=None):", f"    return {{{lookup}}}[command](ctx, args or {{}})"])
        _append_handler(lines, '@ext.view("main")', "render_view(ctx, state)", view["render"])
        if "action" in view:
            _append_handler(lines, '@ext.view_action("main")', "act_on_view(ctx, action, values, state)", view["action"])
    lines.extend(["", 'if __name__ == "__main__":', "    ext.run()", ""])
    source = "\n".join(lines)
    try:
        compile(source, "backend.py", "exec")
    except SyntaxError as error:
        raise ValueError(f"插件代码语法错误（第 {error.lineno} 行）：{error.msg}") from error
    return source


def _parse_view(raw: Any) -> dict[str, str]:
    if not isinstance(raw, dict) or not {"title", "render"} <= raw.keys() or raw.keys() - {"title", "render", "action"}:
        raise ValueError("view 必须包含 title、render，可以包含 action")
    view = {"title": _text(raw["title"], "view.title", 128)}
    for field in ("render", "action"):
        if field in raw:
            code = raw[field]
            if not isinstance(code, str) or not code.strip() or len(code) > _MAX_CODE_CHARS:
                raise ValueError(f"view.{field} 必须是非空 Python 函数体")
            view[field] = code
    return view


def create_python_extension(manager: Extensions, spec: Any) -> dict[str, Any]:
    if not isinstance(spec, dict) or set(spec) - {"id", "name", "description", "version", "commands", "view"}:
        raise ValueError("插件定义字段无效")
    ident = _ident(spec.get("id"), "id")
    name = _text(spec.get("name"), "name", 128)
    description = _text(spec.get("description"), "description", 500, required=False)
    version = spec.get("version") or "1.0.0"
    if not isinstance(version, str) or not _VERSION.fullmatch(version):
        raise ValueError("version 必须是 x.y.z")
    view = _parse_view(spec["view"]) if "view" in spec else None
    raw_commands = spec.get("commands", [])
    if not isinstance(raw_commands, list) or len(raw_commands) > _MAX_COMMANDS or (not raw_commands and view is None):
        raise ValueError(f"插件需要一个视图或至少一个命令，最多 {_MAX_COMMANDS} 个命令")
    commands: list[dict[str, str]] = []
    seen: set[str] = set()
    total_chars = sum(len(view.get(field, "")) for field in ("render", "action")) if view else 0
    for raw in raw_commands:
        if not isinstance(raw, dict) or set(raw) != {"id", "title", "code"}:
            raise ValueError("command 必须且只能包含 id、title、code")
        command_id = _ident(raw.get("id"), "command.id")
        if command_id in seen:
            raise ValueError(f"command.id 重复：{command_id}")
        seen.add(command_id)
        title = _text(raw.get("title"), "command.title", 128)
        code = raw.get("code")
        if not isinstance(code, str):
            raise ValueError("command.code 必须是 Python 代码文本")
        total_chars += len(code)
        commands.append({"id": command_id, "title": title, "code": code})
    if total_chars > _MAX_CODE_CHARS:
        raise ValueError(f"插件代码总长度不能超过 {_MAX_CODE_CHARS} 字符")

    source = _python_source(commands, view)
    backend = source.encode("utf-8")
    commands_meta = [{"id": item["id"], "title": item["title"]} for item in commands]
    views_meta = [{"id": "main", "title": view["title"]}] if view else []
    contributes = {}
    if commands_meta:
        contributes["commands"] = commands_meta
    if views_meta:
        contributes["views"] = views_meta
    manifest = {
        "manifestVersion": 2,
        "apiVersion": 1,
        "id": ident,
        "name": name,
        "version": version,
        "publisher": "GamePilot Personal",
        "description": description or f"Personal plugin: {name}",
        "engines": {"gamepilot": ">=0.2.0"},
        "platforms": _PLATFORMS,
        "runtime": {"type": "python", "entry": "backend.py"},
        "contributes": contributes,
        "checksums": {"backend.py": hashlib.sha256(backend).hexdigest()},
    }
    manifest_bytes = json.dumps(manifest, ensure_ascii=False, indent=2).encode("utf-8")
    parse_manifest(manifest_bytes)

    with tempfile.TemporaryDirectory(prefix="gamepilot-plugin-build-") as temp_dir:
        archive = Path(temp_dir) / f"{ident}.zip"
        with zipfile.ZipFile(archive, "w", zipfile.ZIP_DEFLATED) as package:
            package.writestr("extension.json", manifest_bytes)
            package.writestr("backend.py", backend)
        installed = manager.install(archive)
    manager.set_enabled(ident, True)
    return {
        "id": ident,
        "name": name,
        "version": installed.get("version", version),
        "installed": True,
        "enabled": True,
        "commands": commands_meta,
        "views": views_meta,
    }
