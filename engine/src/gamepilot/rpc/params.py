"""RPC 参数校验/转换的唯一入口（`session.py` 与 `workflows.py` 不再各抄一份）。

语义与拆分前**逐字一致**（错误文案、是否 `strip`、非 bool 时是否回退默认值都照旧）：

- `require_str` / `optional_str` / `require_float`：原 `rpc/session.py` 顶部 helper；
- `flag` / `require_name`：原 `rpc/workflows.py` 顶部 helper（工作流名字必须去空白 + 非空）；
- `coerce`：设备 URI 查询串的标量转换（原 `rpc/session.py::_coerce`）。

注意 `require_str` 与 `require_name` 的差别是刻意的：前者只要求「非空字符串」
（`"   "` 算合法，设备 label 之类原样使用），后者会 `strip()` 并拒绝纯空白。
"""

from __future__ import annotations

from typing import Any

__all__ = ["coerce", "flag", "optional_str", "require_float", "require_name", "require_str"]


def coerce(value: str) -> Any:
    """URI 查询串标量转换：`"true"`/`"false"` → bool，数字串 → int/float，其余保持字符串。"""
    if value.lower() in ("true", "false"):
        return value.lower() == "true"
    for cast in (int, float):
        try:
            return cast(value)
        except ValueError:
            continue
    return value


def require_float(params: dict[str, Any], key: str) -> float:
    """必填数字参数（int/float 都接受），缺了/类型不对报「缺少 {key} 参数（需要数字）」。"""
    value = params.get(key)
    if not isinstance(value, (int, float)):
        raise ValueError(f"缺少 {key} 参数（需要数字）")
    return float(value)


def require_str(params: dict[str, Any], key: str) -> str:
    """必填字符串参数：非空字符串即可（**不 strip**，保持原样）。"""
    value = params.get(key)
    if not isinstance(value, str) or not value:
        raise ValueError(f"缺少参数 {key}")
    return value


def optional_str(params: dict[str, Any], key: str) -> str | None:
    """可选字符串参数：省略 / 非字符串 / 纯空白 → None，否则返回 strip 后的值。"""
    value = params.get(key)
    if not isinstance(value, str):
        return None
    stripped = value.strip()
    return stripped or None


def flag(params: dict[str, Any], key: str, *, default: bool) -> bool:
    """布尔参数：不是 bool 就用默认值（不把 `"false"` 这种字符串当 True）。"""
    value = params.get(key, default)
    return value if isinstance(value, bool) else default


def require_name(params: dict[str, Any], key: str = "name") -> str:
    """必填的名字参数：缺了 / 只有空白都报「缺少参数 {key}」，返回 strip 后的名字。"""
    value = params.get(key)
    if not isinstance(value, str) or not value.strip():
        raise ValueError(f"缺少参数 {key}")
    return value.strip()
