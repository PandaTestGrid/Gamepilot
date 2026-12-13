"""Jev 自动化配置的校验与规范化（`jev.json` 的唯一口径）。

字段与前端 `apps/desktop/src/lib/jev/types.ts` 的 `JevAutomation` 严格一致：

- `version` 必须是 1；`goal` / `recognizers` / `intervalMs` / `confidence` / `maxSteps` /
  `actions` / `questions` 必填，`stop` 可选；
- action 的 `id` 在一份配置里唯一，question 的 `id` 唯一；`next_action` 是运行时保留 id
  （`actions` 多于一个时自动生成），配置里不允许占用；
- `answer` 绑定必须引用存在的 **choice** 问题；`stop.questionId` 必须引用 **noul** 问题；
- 未知字段直接报错（与 `policy.json` 的严格校验一致），避免手写错字段被静默忽略。

错误文案面向玩家（中文、指明哪一项），由 `normalize_automation` 汇总抛出
`JevConfigError`；`validate_automation` 返回错误列表（RPC/测试可分开用）。
"""

from __future__ import annotations

import math
from typing import Any

#: 运行时自动生成的「下一步动作」问题 id（配置不得占用）
NEXT_ACTION_QUESTION_ID = "next_action"
#: 页面元素最多展开多少个选项（TypeSafe System One 的选项上限）
MAX_ELEMENT_OPTIONS = 255
#: `intervalMs` 允许范围（毫秒）
INTERVAL_MS_RANGE = (1, 600_000)
#: `maxSteps` 允许范围
MAX_STEPS_RANGE = (1, 10_000)
#: `wait` 动作的毫秒上限（与 `core/policy_execution.MAX_DELAY_MS` 一致）
MAX_WAIT_MS = 600_000
#: 滑动方向
SWIPE_DIRECTIONS = ("up", "down", "left", "right")
#: 动作类型
ACTION_KINDS = ("tap", "long_press", "swipe", "wait", "key", "text")
#: 问题类型
QUESTION_TYPES = ("choice", "noul")

_TOP_KEYS = {"version", "goal", "recognizers", "intervalMs", "confidence", "maxSteps", "actions", "questions", "routes", "stop"}
_ACTION_KEYS = {"id", "label", "kind", "target", "direction", "from", "to", "ms", "duration_ms", "name", "text", "description"}
_TARGET_KEYS = {"kind", "label", "x", "y", "questionId"}
_DIRECTION_KEYS = {"kind", "value", "questionId"}
_QUESTION_KEYS = {"id", "type", "instructions", "options", "description"}
_OPTIONS_KEYS = {"kind", "items"}
_ITEM_KEYS = {"value", "label"}
_STOP_KEYS = {"questionId", "threshold", "description"}
_ROUTE_KEYS = {"questionId", "value", "actionId"}


class JevConfigError(ValueError):
    """`jev.json` 校验失败（中文原因）。"""


def validate_automation(payload: object) -> list[str]:
    """校验一份 JevAutomation，返回全部错误（空列表 = 合法）。"""
    if not isinstance(payload, dict):
        return [f"Jev 自动化配置必须是对象，收到 {type(payload).__name__}"]
    errors: list[str] = []
    _reject_unknown(payload, _TOP_KEYS, "Jev 自动化配置", errors)

    version = payload.get("version")
    if isinstance(version, bool) or not isinstance(version, int) or version != 1:
        errors.append("version 必须是 1")

    goal = payload.get("goal")
    if not isinstance(goal, str):
        errors.append("goal 必须是字符串")

    _validate_recognizers(payload.get("recognizers"), errors)
    _validate_int(payload.get("intervalMs"), "intervalMs", INTERVAL_MS_RANGE, errors)
    _validate_number(payload.get("confidence"), "confidence", (0.0, 1.0), errors)
    _validate_int(payload.get("maxSteps"), "maxSteps", MAX_STEPS_RANGE, errors)

    questions_by_id = _validate_questions(payload.get("questions"), errors)
    references = _validate_actions(payload.get("actions"), errors)
    _validate_routes(payload.get("routes"), questions_by_id, errors)
    _validate_stop(payload.get("stop"), questions_by_id, errors)

    route_actions = {
        str(route.get("actionId")).strip()
        for route in (payload.get("routes") or [])
        if isinstance(route, dict)
    }
    action_ids = {
        str(action.get("id")).strip()
        for action in (payload.get("actions") or [])
        if isinstance(action, dict)
    }
    for action_id in sorted(route_actions - action_ids):
        errors.append(f"routes 引用的动作不存在：{action_id}")

    for where, question_id in references:
        kind = questions_by_id.get(question_id)
        if kind is None:
            errors.append(f"{where} 引用的 choice 问题不存在：{question_id}")
        elif kind != "choice":
            errors.append(f"{where} 只能引用 choice 问题（{question_id} 是 {kind}）")
    return errors


def normalize_automation(payload: object) -> dict[str, Any]:
    """校验并返回规范化的 JevAutomation（字段顺序稳定，可直接落盘/回传前端）。"""
    errors = validate_automation(payload)
    if errors:
        detail = "；".join(errors[:12]) + ("（还有更多）" if len(errors) > 12 else "")
        raise JevConfigError(f"Jev 自动化配置校验失败：{detail}")
    assert isinstance(payload, dict)  # validate 已保证
    questions = payload.get("questions") or []
    actions = payload.get("actions") or []
    document: dict[str, Any] = {
        "version": 1,
        "goal": str(payload.get("goal") or "").strip(),
        "recognizers": [str(label).strip() for label in (payload.get("recognizers") or [])],
        "intervalMs": int(payload["intervalMs"]),
        "confidence": float(payload["confidence"]),
        "maxSteps": int(payload["maxSteps"]),
        "actions": [_clean_action(action) for action in actions],
        "questions": [_clean_question(question) for question in questions],
    }
    routes = payload.get("routes")
    if routes:
        document["routes"] = [
            {
                "questionId": str(route["questionId"]).strip(),
                "value": str(route["value"]).strip(),
                "actionId": str(route["actionId"]).strip(),
            }
            for route in routes
        ]
    stop = payload.get("stop")
    if stop is not None:
        document["stop"] = {
            "questionId": str(stop["questionId"]).strip(),
            "threshold": float(stop["threshold"]),
            "description": str(stop.get("description") or "").strip(),
        }
    return document


# --------------------------------------------------------------------------- #
# 校验
# --------------------------------------------------------------------------- #


def _reject_unknown(payload: dict[str, Any], allowed: set[str], where: str, errors: list[str]) -> None:
    unknown = sorted(str(key) for key in payload if key not in allowed)
    if unknown:
        errors.append(f"{where} 有未知字段：{' / '.join(unknown)}")


def _validate_description(value: object, where: str, errors: list[str]) -> None:
    if value is None:
        return
    if not isinstance(value, str):
        errors.append(f"{where}.description 必须是字符串")


def _validate_recognizers(value: object, errors: list[str]) -> None:
    if not isinstance(value, list):
        errors.append("recognizers 必须是数组")
        return
    seen: set[str] = set()
    for index, item in enumerate(value):
        if not isinstance(item, str) or not item.strip():
            errors.append(f"recognizers[{index}] 必须是非空字符串")
            continue
        label = item.strip()
        if label in seen:
            errors.append(f"recognizers 里有重复的 label：{label}")
        seen.add(label)


def _validate_routes(value: object, questions_by_id: dict[str, str], errors: list[str]) -> None:
    if value is None:
        return
    if not isinstance(value, list):
        errors.append("routes 必须是数组")
        return
    for index, route in enumerate(value):
        where = f"routes[{index}]"
        if not isinstance(route, dict):
            errors.append(f"{where} 必须是对象")
            continue
        _reject_unknown(route, _ROUTE_KEYS, where, errors)
        question_id = route.get("questionId")
        if not isinstance(question_id, str) or not question_id.strip():
            errors.append(f"{where}.questionId 必须是非空字符串")
        elif questions_by_id.get(question_id.strip()) != "choice":
            errors.append(f"{where}.questionId 必须引用 choice 问题：{question_id}")
        value_text = route.get("value")
        if not isinstance(value_text, str) or not value_text.strip():
            errors.append(f"{where}.value 必须是非空字符串")
        action_id = route.get("actionId")
        if not isinstance(action_id, str) or not action_id.strip():
            errors.append(f"{where}.actionId 必须是非空字符串")


def _validate_int(value: object, where: str, bounds: tuple[int, int], errors: list[str]) -> None:
    if isinstance(value, bool) or not isinstance(value, int):
        errors.append(f"{where} 必须是整数")
        return
    low, high = bounds
    if not low <= int(value) <= high:
        errors.append(f"{where} 必须在 {low}..{high}，收到 {value}")


def _validate_number(value: object, where: str, bounds: tuple[float, float], errors: list[str]) -> None:
    if isinstance(value, bool) or not isinstance(value, (int, float)):
        errors.append(f"{where} 必须是数字")
        return
    number = float(value)
    if not math.isfinite(number):
        errors.append(f"{where} 必须是有限数字")
        return
    low, high = bounds
    if not low <= number <= high:
        errors.append(f"{where} 必须在 {low:g}..{high:g}，收到 {value}")


def _validate_units(value: object, where: str, bounds: tuple[float, float], errors: list[str]) -> None:
    """0..1 归一化坐标/概率。"""
    _validate_number(value, where, bounds, errors)


def _validate_option_items(items: object, where: str, errors: list[str]) -> None:
    if not isinstance(items, list) or not items:
        errors.append(f"{where}.items 必须是非空数组")
        return
    seen: set[str] = set()
    for index, item in enumerate(items):
        if not isinstance(item, dict):
            errors.append(f"{where}.items[{index}] 必须是对象")
            continue
        _reject_unknown(item, _ITEM_KEYS, f"{where}.items[{index}]", errors)
        value = item.get("value")
        label = item.get("label")
        if not isinstance(value, str) or not value.strip():
            errors.append(f"{where}.items[{index}].value 必须是非空字符串")
        elif value.strip() in seen:
            errors.append(f"{where}.items 里有重复的 value：{value.strip()}")
        else:
            seen.add(value.strip())
        if not isinstance(label, str) or not label.strip():
            errors.append(f"{where}.items[{index}].label 必须是非空字符串")


def _validate_questions(value: object, errors: list[str]) -> dict[str, str]:
    """校验 questions，返回 `{questionId: type}`（结构坏掉时尽量收集，供引用检查）。"""
    if not isinstance(value, list):
        errors.append("questions 必须是数组")
        return {}
    kinds: dict[str, str] = {}
    for index, question in enumerate(value):
        where = f"questions[{index}]"
        if not isinstance(question, dict):
            errors.append(f"{where} 必须是对象")
            continue
        _reject_unknown(question, _QUESTION_KEYS, where, errors)
        question_id = question.get("id")
        if not isinstance(question_id, str) or not question_id.strip():
            errors.append(f"{where}.id 必须是非空字符串")
        else:
            question_id = question_id.strip()
            if question_id == NEXT_ACTION_QUESTION_ID:
                errors.append(f"{where}.id「{NEXT_ACTION_QUESTION_ID}」是运行时保留的，请换一个")
            elif question_id in kinds:
                errors.append(f"问题 id 重复：{question_id}")
            else:
                kinds[question_id] = str(question.get("type") or "")
        _validate_description(question.get("description"), where, errors)
        instructions = question.get("instructions")
        if not isinstance(instructions, str) or not instructions.strip():
            errors.append(f"{where}.instructions 必须是非空字符串")
        kind = question.get("type")
        if kind not in QUESTION_TYPES:
            errors.append(f"{where}.type 必须是 {' / '.join(QUESTION_TYPES)}，收到 {kind!r}")
            continue
        if kind == "noul":
            if "options" in question:
                errors.append(f"{where} 是 noul，不能有 options")
            continue
        options = question.get("options")
        if not isinstance(options, dict):
            errors.append(f"{where}.options 必须是对象")
            continue
        _reject_unknown(options, _OPTIONS_KEYS, f"{where}.options", errors)
        option_kind = options.get("kind")
        if option_kind == "fixed":
            if "items" not in options:
                errors.append(f"{where}.options 是 fixed，必须给 items")
            else:
                _validate_option_items(options.get("items"), f"{where}.options", errors)
        elif option_kind == "elements":
            if "items" in options:
                errors.append(f"{where}.options 是 elements，不能手写 items（运行时用识别结果展开）")
        else:
            errors.append(f"{where}.options.kind 必须是 fixed / elements，收到 {option_kind!r}")
    return kinds


def _validate_target(value: object, where: str, errors: list[str]) -> tuple[str, str] | None:
    """校验 target/from；返回 (where, answerQuestionId) 供引用检查。"""
    if not isinstance(value, dict):
        errors.append(f"{where} 必须是对象")
        return None
    _reject_unknown(value, _TARGET_KEYS, where, errors)
    kind = value.get("kind")
    if kind == "fixed-label":
        label = value.get("label")
        if not isinstance(label, str) or not label.strip():
            errors.append(f"{where}.label 必须是非空字符串")
    elif kind == "fixed-point":
        _validate_units(value.get("x"), f"{where}.x", (0.0, 1.0), errors)
        _validate_units(value.get("y"), f"{where}.y", (0.0, 1.0), errors)
    elif kind == "answer":
        question_id = value.get("questionId")
        if not isinstance(question_id, str) or not question_id.strip():
            errors.append(f"{where}.questionId 必须是非空字符串")
            return None
        return (where, question_id.strip())
    else:
        errors.append(f"{where}.kind 必须是 fixed-label / fixed-point / answer，收到 {kind!r}")
    return None


def _validate_direction(value: object, where: str, errors: list[str]) -> tuple[str, str] | None:
    if not isinstance(value, dict):
        errors.append(f"{where} 必须是对象")
        return None
    _reject_unknown(value, _DIRECTION_KEYS, where, errors)
    kind = value.get("kind")
    if kind == "fixed":
        direction = value.get("value")
        if direction not in SWIPE_DIRECTIONS:
            errors.append(f"{where}.value 必须是 {' / '.join(SWIPE_DIRECTIONS)}，收到 {direction!r}")
    elif kind == "answer":
        question_id = value.get("questionId")
        if not isinstance(question_id, str) or not question_id.strip():
            errors.append(f"{where}.questionId 必须是非空字符串")
            return None
        return (where, question_id.strip())
    else:
        errors.append(f"{where}.kind 必须是 fixed / answer，收到 {kind!r}")
    return None


def _validate_actions(value: object, errors: list[str]) -> list[tuple[str, str]]:
    """校验 actions，返回所有 answer 绑定引用。"""
    references: list[tuple[str, str]] = []
    if not isinstance(value, list):
        errors.append("actions 必须是数组")
        return references
    seen: set[str] = set()
    for index, action in enumerate(value):
        where = f"actions[{index}]"
        if not isinstance(action, dict):
            errors.append(f"{where} 必须是对象")
            continue
        _reject_unknown(action, _ACTION_KEYS, where, errors)
        action_id = action.get("id")
        if not isinstance(action_id, str) or not action_id.strip():
            errors.append(f"{where}.id 必须是非空字符串")
        else:
            action_id = action_id.strip()
            if action_id in seen:
                errors.append(f"动作 id 重复：{action_id}")
            seen.add(action_id)
        label = action.get("label")
        if not isinstance(label, str) or not label.strip():
            errors.append(f"{where}.label 必须是非空字符串")
        kind = action.get("kind")
        if kind not in ACTION_KINDS:
            errors.append(f"{where}.kind 必须是 {' / '.join(ACTION_KINDS)}，收到 {kind!r}")
            continue
        _validate_description(action.get("description"), where, errors)
        if kind == "tap" or kind == "long_press":
            if "target" not in action:
                errors.append(f"{where} 是 {kind}，必须给 target")
                continue
            reference = _validate_target(action.get("target"), f"{where}.target", errors)
            if reference is not None:
                references.append(reference)
            if kind == "long_press" and "duration_ms" in action:
                _validate_int(action.get("duration_ms"), f"{where}.duration_ms", (1, MAX_WAIT_MS), errors)
        elif kind == "swipe":
            has_to = "to" in action
            if not has_to and "direction" not in action:
                errors.append(f"{where} 是 swipe，必须给 direction 或 to")
            elif "direction" in action:
                reference = _validate_direction(action.get("direction"), f"{where}.direction", errors)
                if reference is not None:
                    references.append(reference)
            if "from" in action:
                from_ref = _validate_target(action.get("from"), f"{where}.from", errors)
                if from_ref is not None:
                    references.append(from_ref)
            if has_to:
                to_value = action.get("to")
                if isinstance(to_value, dict) and to_value.get("kind") not in ("fixed-point", "answer"):
                    errors.append(f"{where}.to.kind 必须是 fixed-point 或 answer")
                to_ref = _validate_target(to_value, f"{where}.to", errors)
                if to_ref is not None:
                    references.append(to_ref)
        elif kind == "wait":
            _validate_int(action.get("ms"), f"{where}.ms", (1, MAX_WAIT_MS), errors)
        elif kind == "key":
            name = action.get("name")
            if not isinstance(name, str) or not name.strip():
                errors.append(f"{where}.name 必须是非空字符串")
        else:  # text
            text = action.get("text")
            if not isinstance(text, str) or not text.strip():
                errors.append(f"{where}.text 必须是非空字符串")
    return references


def _validate_stop(value: object, questions_by_id: dict[str, str], errors: list[str]) -> None:
    if value is None:
        return
    if not isinstance(value, dict):
        errors.append("stop 必须是对象")
        return
    _reject_unknown(value, _STOP_KEYS, "stop", errors)
    _validate_description(value.get("description"), "stop", errors)
    threshold = value.get("threshold")
    _validate_number(threshold, "stop.threshold", (0.0, 1.0), errors)
    question_id = value.get("questionId")
    if not isinstance(question_id, str) or not question_id.strip():
        errors.append("stop.questionId 必须是非空字符串")
        return
    question_id = question_id.strip()
    kind = questions_by_id.get(question_id)
    if kind is None:
        errors.append(f"stop 引用的 noul 问题不存在：{question_id}")
    elif kind != "noul":
        errors.append(f"stop 只能引用 noul 问题（{question_id} 是 {kind or '(未知)'}）")


# --------------------------------------------------------------------------- #
# 规范化
# --------------------------------------------------------------------------- #


def _clean_action(action: dict[str, Any]) -> dict[str, Any]:
    kind = str(action["kind"])
    cleaned: dict[str, Any] = {
        "id": str(action["id"]).strip(),
        "label": str(action["label"]).strip(),
        "kind": kind,
        "description": str(action.get("description") or "").strip(),
    }
    if kind == "tap" or kind == "long_press":
        cleaned["target"] = _clean_target(action["target"])
        if kind == "long_press":
            cleaned["duration_ms"] = int(action.get("duration_ms") or 600)
    elif kind == "swipe":
        if "direction" in action:
            cleaned["direction"] = _clean_direction(action["direction"])
        if "from" in action:
            cleaned["from"] = _clean_target(action["from"])
        if "to" in action:
            cleaned["to"] = _clean_target(action["to"])
    elif kind == "wait":
        cleaned["ms"] = int(action["ms"])
    elif kind == "key":
        cleaned["name"] = str(action["name"]).strip()
    else:  # text
        cleaned["text"] = str(action["text"])
    return cleaned


def _clean_target(target: dict[str, Any]) -> dict[str, Any]:
    kind = str(target["kind"])
    if kind == "fixed-label":
        return {"kind": kind, "label": str(target["label"]).strip()}
    if kind == "fixed-point":
        return {"kind": kind, "x": float(target["x"]), "y": float(target["y"])}
    return {"kind": kind, "questionId": str(target["questionId"]).strip()}


def _clean_direction(direction: dict[str, Any]) -> dict[str, Any]:
    if str(direction["kind"]) == "fixed":
        return {"kind": "fixed", "value": str(direction["value"])}
    return {"kind": "answer", "questionId": str(direction["questionId"]).strip()}


def _clean_question(question: dict[str, Any]) -> dict[str, Any]:
    kind = str(question["type"])
    cleaned: dict[str, Any] = {
        "id": str(question["id"]).strip(),
        "type": kind,
        "instructions": str(question["instructions"]).strip(),
        "description": str(question.get("description") or "").strip(),
    }
    if kind == "choice":
        options = question["options"]
        if str(options["kind"]) == "fixed":
            cleaned["options"] = {
                "kind": "fixed",
                "items": [
                    {"value": str(item["value"]).strip(), "label": str(item["label"]).strip()}
                    for item in options["items"]
                ],
            }
        else:
            cleaned["options"] = {"kind": "elements"}
    return cleaned


__all__ = [
    "ACTION_KINDS",
    "INTERVAL_MS_RANGE",
    "MAX_ELEMENT_OPTIONS",
    "MAX_STEPS_RANGE",
    "MAX_WAIT_MS",
    "NEXT_ACTION_QUESTION_ID",
    "QUESTION_TYPES",
    "SWIPE_DIRECTIONS",
    "JevConfigError",
    "normalize_automation",
    "validate_automation",
]
