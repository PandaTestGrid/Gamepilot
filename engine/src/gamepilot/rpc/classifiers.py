"""分类器登记表 RPC：`classifier.models` / `classifier.report` / `classifier.remove`。

分类器由 `model.train.start`（`method:"classifier"`）训练并登记到 `config_dir()/classifiers/`；
本模块只读/删登记表，不碰 YOLO 模型目录（`yolo.models` / `model.remove` 不变）。
"""

from __future__ import annotations

from typing import TYPE_CHECKING, Any

from ..core.classifier import classifier_registry
from ..protocol import METHOD_CLASSIFIER_MODELS, METHOD_CLASSIFIER_REMOVE, METHOD_CLASSIFIER_REPORT
from .params import require_str

if TYPE_CHECKING:  # 避免循环导入
    from .stdio import RpcServer

__all__ = ["register"]


def _models() -> list[dict[str, Any]]:
    return classifier_registry.list_models()


def register(server: RpcServer) -> None:
    @server.method(METHOD_CLASSIFIER_MODELS)
    def _classifier_models(_params: dict[str, Any]) -> dict[str, Any]:
        return {"models": _models(), "dir": str(classifier_registry.classifier_dir())}

    @server.method(METHOD_CLASSIFIER_REPORT)
    def _classifier_report(params: dict[str, Any]) -> dict[str, Any]:
        name = require_str(params, "name")
        if classifier_registry.read_meta(name) is None:
            raise ValueError(f"分类器不存在：{name}")
        report = classifier_registry.read_report(name)
        if report is None:
            raise ValueError(f"分类器没有训练报告：{name}")
        return report

    @server.method(METHOD_CLASSIFIER_REMOVE)
    def _classifier_remove(params: dict[str, Any]) -> dict[str, Any]:
        name = require_str(params, "name")
        if not classifier_registry.remove(name):
            raise ValueError(f"分类器不存在：{name}")
        return {"removed": True, "models": _models()}
