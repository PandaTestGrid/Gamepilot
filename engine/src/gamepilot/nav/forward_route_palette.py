"""Colour palette semantics of the forward route planner (class colour -> safe / person / ground)."""
from __future__ import annotations

import re
from collections.abc import Iterable, Mapping, Sequence
from dataclasses import dataclass
from typing import Any

import numpy as np

PERSON_LABELS = frozenset({"person", "pedestrian", "character", "player", "行人", "人", "人物", "角色"})
_HEX6 = re.compile(r"#[0-9a-f]{6}")
_HEX3 = re.compile(r"#[0-9a-f]{3}")


def normalize_label(label: str) -> str:
    """Labels are compared trimmed and lower-cased."""
    return label.strip().lower()


def color_key(color: Any) -> int | None:
    """``"#rrggbb"`` / ``"#rgb"`` (trimmed, any case) -> 24-bit key, otherwise ``None``."""
    if not isinstance(color, str):
        return None
    text = color.strip().lower()
    if _HEX6.fullmatch(text):
        return int(text[1:], 16)
    if _HEX3.fullmatch(text):
        return int("".join(c + c for c in text[1:]), 16)
    return None


@dataclass(frozen=True)
class Palette:
    """24-bit colour keys classified as safe ground, and keys that belong to a person label."""

    safe_keys: frozenset[int]
    person_keys: frozenset[int]


def build_palette(classes: Sequence[Mapping[str, Any]], ground: Iterable[str], blocked: Iterable[str]) -> Palette:
    """Safe iff the label is ground and not blocked; a colour shared by two classes is unsafe unless
    both are the same safe label. Classes without a valid colour are skipped."""
    ground_set = {normalize_label(label) for label in ground}
    blocked_set = {normalize_label(label) for label in blocked}
    palette: dict[int, tuple[str, bool]] = {}
    person: set[int] = set()
    for cls in classes:
        key = color_key(cls.get("color"))
        if key is None:
            continue
        label = normalize_label(cls["label"])
        if label in PERSON_LABELS:
            person.add(key)
        prior = palette.get(key)
        safe = label in ground_set and label not in blocked_set and (prior is None or (prior[0] == label and prior[1]))
        palette[key] = (label, safe)
    return Palette(frozenset(k for k, (_, safe) in palette.items() if safe), frozenset(person))


def pixel_codes(rgba: np.ndarray) -> np.ndarray:
    """View ``[H, W, 4]`` uint8 RGBA as ``[H, W]`` little-endian uint32 (R | G<<8 | B<<16 | A<<24)."""
    height, width = rgba.shape[:2]
    return np.ascontiguousarray(rgba).view("<u4").reshape(height, width)


def keys_match(codes: np.ndarray, keys: Iterable[int]) -> np.ndarray:
    """Bool mask of fully opaque pixels whose RGB equals one of the 24-bit ``keys``."""
    targets = np.array(
        [((k >> 16) & 255) | (((k >> 8) & 255) << 8) | ((k & 255) << 16) | (255 << 24) for k in keys], dtype=np.uint32
    )
    if targets.size == 0:
        return np.zeros(codes.shape, dtype=bool)
    if targets.size <= 16:
        out = codes == targets[0]
        for target in targets[1:]:
            out |= codes == target
        return out
    return np.isin(codes, targets)


def literal_ground_keys(classes: Sequence[Mapping[str, Any]], ground: Iterable[str], trim: bool) -> frozenset[int]:
    """Ground colours the way road-front/repair read them: a class counts when its label is listed and its
    lower-cased colour is literally ``#rrggbb`` (no trimming of the colour, no ``#rgb`` expansion).
    ``trim`` selects whether labels are trimmed (repair) or only lower-cased (road front)."""
    norm = (lambda s: s.strip().lower()) if trim else (lambda s: s.lower())
    ids = {norm(label) for label in ground}
    keys: set[int] = set()
    for cls in classes:
        color = cls.get("color")
        if isinstance(color, str) and norm(cls["label"]) in ids and _HEX6.fullmatch(color.lower()):
            keys.add(int(color.lower()[1:], 16))
    return frozenset(keys)
