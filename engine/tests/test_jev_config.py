"""`jev_config` / `jev_store` 的校验与规范化：字段、唯一 id、引用、stop=noul。"""

from __future__ import annotations

import copy
import json
from pathlib import Path
from typing import Any

import pytest

from gamepilot.jev.config import JevConfigError, normalize_automation, validate_automation
from gamepilot.jev.store import has_jev, jev_path, load_jev, save_jev


def _valid() -> dict[str, Any]:
    return {
        "version": 1,
        "goal": " 探索地图并击败敌人 ",
        "recognizers": ["enemy", "door"],
        "intervalMs": 800,
        "confidence": 0.55,
        "maxSteps": 200,
        "actions": [
            {"id": "hit", "label": "攻击", "kind": "tap", "target": {"kind": "fixed-label", "label": "enemy"}},
            {
                "id": "walk",
                "label": "向上走",
                "kind": "swipe",
                "direction": {"kind": "fixed", "value": "up"},
                "from": {"kind": "fixed-point", "x": 0.5, "y": 0.8},
            },
            {"id": "wait", "label": "等一下", "kind": "wait", "ms": 500},
        ],
        "questions": [
            {"id": "danger", "type": "noul", "instructions": "画面危险吗？"},
            {"id": "target", "type": "choice", "instructions": "选一个目标", "options": {"kind": "elements"}},
            {
                "id": "mood",
                "type": "choice",
                "instructions": "角色心情",
                "options": {"kind": "fixed", "items": [{"value": "happy", "label": "开心"}]},
            },
        ],
        "stop": {"questionId": "danger", "threshold": 0.8},
    }


def _errors(payload: object) -> list[str]:
    return validate_automation(payload)


def _broken(mutate: Any) -> dict[str, Any]:
    payload = _valid()
    mutate(payload)
    return payload


def test_valid_config_has_no_errors() -> None:
    assert _errors(_valid()) == []


def test_normalize_is_idempotent_and_strips_strings() -> None:
    normalized = normalize_automation(_valid())
    assert normalized["goal"] == "探索地图并击败敌人"
    assert normalized["confidence"] == 0.55
    assert normalized["actions"][2] == {"id": "wait", "label": "等一下", "kind": "wait", "ms": 500, "description": ""}
    assert normalized["questions"][1]["options"] == {"kind": "elements"}
    assert normalize_automation(normalized) == normalized


def test_stop_is_optional_and_omitted_when_absent() -> None:
    payload = _valid()
    payload.pop("stop")
    normalized = normalize_automation(payload)
    assert "stop" not in normalized


def test_non_object_is_rejected() -> None:
    assert _errors("nope") == ["Jev 自动化配置必须是对象，收到 str"]


def test_version_must_be_one() -> None:
    assert any("version 必须是 1" in error for error in _errors(_broken(lambda p: p.update(version=2))))


def test_unknown_top_level_field_is_rejected() -> None:
    errors = _errors(_broken(lambda p: p.update(extra=1)))
    assert any("未知字段" in error and "extra" in error for error in errors)


def test_recognizers_must_be_unique_non_empty_strings() -> None:
    errors = _errors(_broken(lambda p: p.update(recognizers=["enemy", "enemy", " "])))
    assert any("重复的 label" in error for error in errors)
    assert any("必须是非空字符串" in error for error in errors)


def test_numeric_ranges() -> None:
    payload = _broken(lambda p: p.update(intervalMs=0, confidence=1.5, maxSteps=0))
    errors = _errors(payload)
    assert any("intervalMs" in error for error in errors)
    assert any("confidence" in error for error in errors)
    assert any("maxSteps" in error for error in errors)


def test_duplicate_action_id_is_rejected() -> None:
    def mutate(payload: dict[str, Any]) -> None:
        payload["actions"][1]["id"] = "hit"

    assert any("动作 id 重复" in error for error in _errors(_broken(mutate)))


def test_action_unknown_field_is_rejected() -> None:
    def mutate(payload: dict[str, Any]) -> None:
        payload["actions"][0]["speed"] = 2

    assert any("未知字段" in error and "speed" in error for error in _errors(_broken(mutate)))


def test_tap_requires_target_and_valid_point() -> None:
    def missing(payload: dict[str, Any]) -> None:
        payload["actions"][0].pop("target")

    def bad_point(payload: dict[str, Any]) -> None:
        payload["actions"][0]["target"] = {"kind": "fixed-point", "x": 1.5, "y": 0.5}

    assert any("必须给 target" in error for error in _errors(_broken(missing)))
    assert any("x 必须在 0..1" in error for error in _errors(_broken(bad_point)))


def test_answer_binding_requires_existing_choice_question() -> None:
    def missing(payload: dict[str, Any]) -> None:
        payload["actions"][0]["target"] = {"kind": "answer", "questionId": "nope"}

    def noul(payload: dict[str, Any]) -> None:
        payload["actions"][0]["target"] = {"kind": "answer", "questionId": "danger"}

    assert any("引用的 choice 问题不存在" in error for error in _errors(_broken(missing)))
    assert any("只能引用 choice 问题" in error for error in _errors(_broken(noul)))


def test_swipe_direction_and_from_bindings() -> None:
    def bad_direction(payload: dict[str, Any]) -> None:
        payload["actions"][1]["direction"] = {"kind": "fixed", "value": "sideways"}

    def answer_direction(payload: dict[str, Any]) -> None:
        payload["actions"][1]["direction"] = {"kind": "answer", "questionId": "target"}

    assert any("必须是 up / down / left / right" in error for error in _errors(_broken(bad_direction)))
    assert _errors(_broken(answer_direction)) == []


def test_wait_requires_positive_ms() -> None:
    def mutate(payload: dict[str, Any]) -> None:
        payload["actions"][2]["ms"] = 0

    assert any("ms 必须在 1..600000" in error for error in _errors(_broken(mutate)))


def test_question_ids_must_be_unique_and_not_reserved() -> None:
    reserved = _broken(lambda p: p["questions"][0].update(id="next_action"))
    duplicated = _broken(lambda p: p["questions"][1].update(id="danger"))
    assert any("运行时保留" in error for error in _errors(reserved))
    assert any("问题 id 重复" in error for error in _errors(duplicated))


def test_noul_has_no_options_and_choice_requires_options() -> None:
    def noul_options(payload: dict[str, Any]) -> None:
        payload["questions"][0]["options"] = {"kind": "elements"}

    def choice_without_options(payload: dict[str, Any]) -> None:
        payload["questions"][1].pop("options")

    assert any("是 noul，不能有 options" in error for error in _errors(_broken(noul_options)))
    assert any("options 必须是对象" in error for error in _errors(_broken(choice_without_options)))


def test_fixed_choice_items_must_be_non_empty_and_unique() -> None:
    def empty(payload: dict[str, Any]) -> None:
        payload["questions"][2]["options"]["items"] = []

    def duplicate(payload: dict[str, Any]) -> None:
        payload["questions"][2]["options"]["items"].append({"value": "happy", "label": "重复"})

    assert any("items 必须是非空数组" in error for error in _errors(_broken(empty)))
    assert any("重复的 value" in error for error in _errors(_broken(duplicate)))


def test_elements_options_must_not_have_items() -> None:
    def mutate(payload: dict[str, Any]) -> None:
        payload["questions"][1]["options"]["items"] = [{"value": "x", "label": "x"}]

    assert any("不能手写 items" in error for error in _errors(_broken(mutate)))


def test_stop_must_reference_noul() -> None:
    def choice(payload: dict[str, Any]) -> None:
        payload["stop"] = {"questionId": "target", "threshold": 0.5}

    def missing(payload: dict[str, Any]) -> None:
        payload["stop"] = {"questionId": "nope", "threshold": 0.5}

    def bad_threshold(payload: dict[str, Any]) -> None:
        payload["stop"] = {"questionId": "danger", "threshold": 2}

    assert any("只能引用 noul 问题" in error for error in _errors(_broken(choice)))
    assert any("noul 问题不存在" in error for error in _errors(_broken(missing)))
    assert any("threshold" in error for error in _errors(_broken(bad_threshold)))


def test_normalize_raises_with_readable_message() -> None:
    payload = _broken(lambda p: p.update(version=9))
    with pytest.raises(JevConfigError, match="校验失败"):
        normalize_automation(payload)


def test_store_round_trip_and_broken_file_refusal(tmp_path: Path) -> None:
    root = str(tmp_path)
    assert jev_path("") == ""
    assert has_jev(root) is False
    assert load_jev(root) is None

    saved = save_jev(root, _valid())
    assert jev_path(root) == str(tmp_path / "jev.json")
    assert has_jev(root) is True
    assert load_jev(root) == saved
    assert json.loads((tmp_path / "jev.json").read_text(encoding="utf-8")) == saved

    (tmp_path / "jev.json").write_text("{broken", encoding="utf-8")
    with pytest.raises(JevConfigError, match="不是合法 JSON"):
        load_jev(root)
    with pytest.raises(JevConfigError, match="不是合法 JSON"):
        save_jev(root, _valid())
    assert (tmp_path / "jev.json").read_text(encoding="utf-8") == "{broken"


def test_store_rejects_invalid_payload_without_touching_file(tmp_path: Path) -> None:
    root = str(tmp_path)
    save_jev(root, _valid())
    before = (tmp_path / "jev.json").read_bytes()
    broken = copy.deepcopy(_valid())
    broken["version"] = 2
    with pytest.raises(JevConfigError, match="校验失败"):
        save_jev(root, broken)
    assert (tmp_path / "jev.json").read_bytes() == before


def test_store_without_workflow_is_a_first_class_error(tmp_path: Path) -> None:
    assert has_jev("") is False
    with pytest.raises(JevConfigError, match="还没有选择脚本"):
        load_jev("")
    with pytest.raises(JevConfigError, match="还没有选择脚本"):
        save_jev("", _valid())


def test_new_action_kinds_validate_and_normalize() -> None:
    payload = _valid()
    payload["actions"] = [
        {"id": "hold", "label": "长按", "kind": "long_press", "target": {"kind": "fixed-point", "x": 0.5, "y": 0.5}},
        {"id": "key", "label": "返回", "kind": "key", "name": "back"},
        {"id": "text", "label": "输入", "kind": "text", "text": "hello"},
    ]
    assert _errors(payload) == []
    normalized = normalize_automation(payload)
    assert normalized["actions"][0]["duration_ms"] == 600
    assert normalized["actions"][1]["name"] == "back"
    assert normalized["actions"][2]["text"] == "hello"


def test_description_is_kept_and_stripped() -> None:
    payload = _valid()
    payload["actions"][0]["description"] = " 打敌人 "
    payload["questions"][2]["description"] = " 心情 "
    payload["stop"]["description"] = " 危险就停 "
    normalized = normalize_automation(payload)
    assert normalized["actions"][0]["description"] == "打敌人"
    assert normalized["questions"][2]["description"] == "心情"
    assert normalized["stop"]["description"] == "危险就停"


def test_action_kind_errors_mention_supported_kinds() -> None:
    payload = _valid()
    payload["actions"][0]["kind"] = "fly"
    errors = _errors(payload)
    assert any("kind 必须是" in item for item in errors)


def test_key_and_text_require_content() -> None:
    payload = _valid()
    payload["actions"] = [
        {"id": "key", "label": "键", "kind": "key", "name": ""},
        {"id": "text", "label": "字", "kind": "text", "text": "  "},
    ]
    errors = _errors(payload)
    assert any("name 必须是非空字符串" in item for item in errors)
    assert any("text 必须是非空字符串" in item for item in errors)
