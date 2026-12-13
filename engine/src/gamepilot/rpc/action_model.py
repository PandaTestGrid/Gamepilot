"""游戏操作模型 RPC：`action.predict`（一次性、非流式）。

模型配置（Base URL / Key / 模型名 / 模式 / system / 历史 / 当前帧）由界面随请求传入，
引擎只用不存。图片是 base64（可带 `data:` 前缀），由 `core.action_model` 统一拼成
OpenAI 多模态消息后请求。
"""

from __future__ import annotations

import logging
from typing import TYPE_CHECKING, Any

from ..core import action_model
from ..protocol import METHOD_ACTION_PREDICT
from .params import optional_str, require_str

if TYPE_CHECKING:  # 避免循环导入
    from .session import SessionManager
    from .stdio import RpcServer

logger = logging.getLogger("gamepilot.rpc.action_model")

__all__ = ["register"]


def _history(value: Any) -> list[dict[str, Any]]:
    if value is None:
        return []
    if not isinstance(value, list):
        raise ValueError("history 必须是数组")
    out: list[dict[str, Any]] = []
    for item in value:
        if not isinstance(item, dict):
            continue
        out.append(
            {
                "image": str(item.get("image") or ""),
                "action": str(item.get("action") or ""),
            }
        )
    return out


def register(server: RpcServer, manager: SessionManager) -> None:
    """注册 `action.predict`（不依赖设备，manager 仅保持签名一致）。"""
    _ = manager

    @server.method(METHOD_ACTION_PREDICT)
    def _predict(params: dict[str, Any]) -> dict[str, Any]:
        base_url = require_str(params, "baseUrl")
        api_key = optional_str(params, "apiKey") or ""
        model = optional_str(params, "model") or ""
        mode = optional_str(params, "mode") or "llamacpp"
        if mode not in ("llamacpp", "vllm"):
            mode = "llamacpp"
        system = require_str(params, "system")
        image = require_str(params, "image")
        history = _history(params.get("history"))
        temperature = params.get("temperature")
        max_tokens = params.get("maxTokens")
        messages = action_model.build_messages(
            system=system,
            history=history,
            image=image,
            mode=mode,
        )
        logger.info(
            "操作模型预测: model=%s mode=%s 历史=%d",
            model or "(默认)",
            mode,
            len(history),
        )
        content = action_model.predict(
            base_url=base_url,
            api_key=api_key,
            model=model,
            messages=messages,
            mode=mode,
            temperature=float(temperature) if isinstance(temperature, (int, float)) else None,
            max_tokens=int(max_tokens) if isinstance(max_tokens, (int, float)) else None,
        )
        return {"content": content}
