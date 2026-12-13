"""`model.train.*` / `classifier.*` 的 RPC 字面量守卫（只看本特性的方法，不受其它域的契约漂移影响）。"""

from __future__ import annotations

import re

import pytest

from tests.test_contract import REPO_ROOT, RPC_DOC, _protocol_constants, _registered_methods

CLASSIFIER_METHODS = {"classifier.models", "classifier.report", "classifier.remove"}
TRAIN_METHODS = {"model.train.start", "model.train.status", "model.train.cancel", "model.dataset.preview"}


def test_classifier_methods_are_declared_and_registered_in_both_directions() -> None:
    declared = {value for value in _protocol_constants().values() if value.startswith("classifier.")}
    registered = {value for value in _registered_methods() if value.startswith("classifier.")}
    assert declared == registered == CLASSIFIER_METHODS


def test_train_methods_still_declared_and_registered() -> None:
    assert set(_protocol_constants().values()) >= TRAIN_METHODS
    assert set(_registered_methods()) >= TRAIN_METHODS


@pytest.mark.skipif(not RPC_DOC.exists(), reason="没有 docs/rpc.md")
def test_rpc_doc_documents_new_methods_and_parameters() -> None:
    doc = RPC_DOC.read_text(encoding="utf-8")
    documented = set(re.findall(r"`([a-z][a-zA-Z0-9]*\.[a-z][a-zA-Z0-9.]*)`", doc))
    assert documented >= CLASSIFIER_METHODS
    for literal in (
        "mergeClasses",
        "splitBy",
        "imageSources",
        "hardBlockers",
        "role: \"locator\"",
        "pip install onnx",
        "frame-block",
    ):
        assert literal in doc, f"docs/rpc.md 没写 {literal}"


def test_repo_root_resolves() -> None:
    assert (REPO_ROOT / "engine" / "src" / "gamepilot" / "protocol.py").is_file()
