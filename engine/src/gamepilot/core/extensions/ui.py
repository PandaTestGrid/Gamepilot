"""Declarative extension view schema validation.

插件通过 JSON UI 树向宿主描述界面；宿主用 React 渲染，不执行插件自带的 HTML/JS。
节点类型保持少量、可校验：stack/row/section/text/button/form/divider/list/image。
"""

from __future__ import annotations

import json
from typing import Any

MAX_NODES = 500
MAX_DEPTH = 12
MAX_CHILDREN = 200
MAX_TEXT = 4000
MAX_LABEL = 128
MAX_FIELDS = 64
MAX_ITEMS = 200
MAX_IMAGE_BYTES = 4 * 1024 * 1024
MAX_STATE_BYTES = 256 * 1024
MAX_VALUES_BYTES = 256 * 1024

_ACTION = "action"
_FIELD_KINDS = {"text", "number", "select", "checkbox", "textarea"}


def _text(value: Any, limit: int, what: str) -> str:
    if not isinstance(value, str) or len(value) > limit:
        raise ValueError(f"Invalid UI {what}")
    return value


def _label(value: Any, what: str) -> str:
    if not isinstance(value, str) or not value.strip() or len(value) > MAX_LABEL:
        raise ValueError(f"Invalid UI {what}")
    return value


def _action(value: Any) -> str:
    if not isinstance(value, str) or not value or len(value) > 128:
        raise ValueError("Invalid UI action")
    return value


def _json_size(value: Any, limit: int, what: str) -> Any:
    try:
        encoded = json.dumps(value, ensure_ascii=False, allow_nan=False, separators=(",", ":")).encode("utf-8")
    except (TypeError, ValueError) as exc:
        raise ValueError(f"Invalid UI {what}") from exc
    if len(encoded) > limit:
        raise ValueError(f"UI {what} too large: {len(encoded)} > {limit} bytes")
    return value


def _scalar(value: Any, name: str) -> None:
    if value is None or isinstance(value, (str, bool, int, float)):
        if isinstance(value, str) and len(value) > MAX_TEXT:
            raise ValueError(f"UI field {name} too long")
        return
    raise ValueError(f"Invalid UI field value {name}")


def _field(value: Any, seen: set[str]) -> None:
    if not isinstance(value, dict):
        raise ValueError("Invalid UI form field: each field must be an object")
    allowed = {"name", "label", "kind", "value", "options", "placeholder"}
    unknown = sorted(set(value) - allowed)
    if unknown:
        raise ValueError(f"Invalid UI form field: unknown key(s) {', '.join(unknown)}; field uses name, label, kind (not type)")
    missing = sorted({"name", "label", "kind"} - set(value))
    if missing:
        raise ValueError(f"Invalid UI form field: missing key(s) {', '.join(missing)}")
    name = value["name"]
    if not isinstance(name, str) or not name or len(name) > 64 or name in seen:
        raise ValueError(f"Invalid UI form field name: {name!r} (must be unique, 1-64 characters)")
    seen.add(name)
    _label(value["label"], "field label")
    kind = value["kind"]
    if kind not in _FIELD_KINDS:
        raise ValueError(f"Invalid UI form field kind: {kind!r}; expected text, number, select, checkbox or textarea")
    if "value" in value:
        _scalar(value["value"], name)
    if "placeholder" in value:
        _text(value["placeholder"], MAX_LABEL, "placeholder")
    if kind == "select":
        options = value.get("options")
        if not isinstance(options, list) or not 1 <= len(options) <= MAX_ITEMS:
            raise ValueError("Invalid UI select options")
        for option in options:
            if not isinstance(option, dict) or set(option) != {"label", "value"}:
                raise ValueError("Invalid UI select option")
            _label(option["label"], "option label")
            _scalar(option["value"], name)


def _node(value: Any, *, depth: int, count: list[int]) -> None:
    count[0] += 1
    if count[0] > MAX_NODES or depth > MAX_DEPTH:
        raise ValueError("UI tree too large/deep")
    if not isinstance(value, dict) or not isinstance(value.get("type"), str):
        raise ValueError("Invalid UI node")
    kind = value["type"]
    if kind in {"stack", "row", "section"}:
        fields = {"type", "children", "title"} if kind == "section" else {"type", "children"}
        if set(value) - fields or not isinstance(value.get("children"), list):
            raise ValueError("Invalid UI container")
        if kind == "section":
            _label(value.get("title"), "section title")
        children = value["children"]
        if len(children) > MAX_CHILDREN:
            raise ValueError("UI container too many children")
        for child in children:
            _node(child, depth=depth + 1, count=count)
        return
    if kind == "text":
        if set(value) - {"type", "text", "muted"} or "text" not in value:
            raise ValueError("Invalid UI text")
        _text(value["text"], MAX_TEXT, "text")
        if "muted" in value and type(value["muted"]) is not bool:
            raise ValueError("Invalid UI text")
        return
    if kind == "button":
        if set(value) - {"type", "label", "action", "variant", "disabled", "values"}:
            raise ValueError("Invalid UI button")
        if not {"label", "action"} <= set(value):
            raise ValueError("Invalid UI button")
        _label(value["label"], "button label")
        _action(value["action"])
        if "variant" in value and value["variant"] not in ("primary", "secondary"):
            raise ValueError("Invalid UI button variant")
        if "disabled" in value and type(value["disabled"]) is not bool:
            raise ValueError("Invalid UI button")
        if "values" in value:
            if not isinstance(value["values"], dict):
                raise ValueError("Invalid UI button values")
            _json_size(value["values"], MAX_VALUES_BYTES, "values")
        return
    if kind == "form":
        if set(value) - {"type", "action", "submitLabel", "fields"}:
            raise ValueError("Invalid UI form")
        if not {"action", "fields"} <= set(value):
            raise ValueError("Invalid UI form")
        _action(value["action"])
        if "submitLabel" in value:
            _label(value["submitLabel"], "submit label")
        fields = value["fields"]
        if not isinstance(fields, list) or not 1 <= len(fields) <= MAX_FIELDS:
            raise ValueError("Invalid UI form fields")
        seen: set[str] = set()
        for field in fields:
            _field(field, seen)
        return
    if kind == "divider":
        if set(value) - {"type"}:
            raise ValueError("Invalid UI divider")
        return
    if kind == "list":
        if set(value) - {"type", "items"} or not isinstance(value.get("items"), list):
            raise ValueError("Invalid UI list")
        items = value["items"]
        if len(items) > MAX_ITEMS:
            raise ValueError("UI list too long")
        for item in items:
            if not isinstance(item, dict) or set(item) - {"text", "detail", "action", "values"}:
                raise ValueError("Invalid UI list item")
            if "text" not in item:
                raise ValueError("Invalid UI list item")
            _text(item["text"], MAX_TEXT, "list text")
            if "detail" in item:
                _text(item["detail"], MAX_TEXT, "list detail")
            if "action" in item:
                _action(item["action"])
            if "values" in item:
                if not isinstance(item["values"], dict):
                    raise ValueError("Invalid UI list item values")
                _json_size(item["values"], MAX_VALUES_BYTES, "values")
        return
    if kind == "image":
        if set(value) - {"type", "src", "alt", "maxHeight"}:
            raise ValueError("Invalid UI image")
        src = value.get("src")
        if (
            not isinstance(src, str)
            or not src.startswith(("data:image/png;base64,", "data:image/jpeg;base64,", "data:image/webp;base64,"))
            or len(src) > MAX_IMAGE_BYTES
        ):
            raise ValueError("Invalid UI image src")
        if "alt" in value:
            _text(value["alt"], MAX_LABEL, "image alt")
        if "maxHeight" in value:
            height = value["maxHeight"]
            if type(height) is not int or not 16 <= height <= 4096:
                raise ValueError("Invalid UI image maxHeight")
        return
    raise ValueError(f"Unsupported UI node type: {kind}")


def validate_ui(value: Any) -> Any:
    if not isinstance(value, dict) or not isinstance(value.get("type"), str):
        raise ValueError("Invalid UI tree")
    _node(value, depth=0, count=[0])
    return value


def validate_state(value: Any) -> Any:
    return _json_size(value, MAX_STATE_BYTES, "state")


def validate_values(value: Any) -> Any:
    if value is None:
        return {}
    if not isinstance(value, dict):
        raise ValueError("Invalid UI action values")
    return _json_size(value, MAX_VALUES_BYTES, "values")
