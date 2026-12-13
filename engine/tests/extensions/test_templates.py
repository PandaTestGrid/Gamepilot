from __future__ import annotations

import base64
import threading

import cv2
import numpy as np
import pytest
from test_vision import vision  # noqa: F401

from gamepilot.core.extensions.newtemplates import decode_templates, match_frame


def test_rpc_to_permission_guard_to_actual_png_matching(tmp_path, monkeypatch, vision):  # noqa: F811
    from test_extensions import Models, package
    from test_vision_rpc import Server

    from gamepilot.core.extensions import Extensions
    from gamepilot.rpc import extensions

    manager = Extensions(tmp_path / "installed", Models())
    manager.install(package(tmp_path, {"permissions": ["vision.read"]}))
    monkeypatch.setattr(extensions, "EXTENSIONS", manager)
    server = Server()
    extensions.register(server, vision)
    item, glyph = template()
    frame = np.full((100, 200, 3), 180, dtype=np.uint8)
    frame[20:44, 30:48] = glyph
    frame[60:84, 130:148] = glyph
    vision.sessions.sessions["dev"].last_frame = frame
    result = server.handlers["extension.call"](
        {
            "id": "test-tool",
            "method": "vision.matchTemplates",
            "params": {
                "deviceId": "dev",
                "templates": [item],
                "regions": [{"id": "hand", "x": 0, "y": 0, "width": 1, "height": 1}],
                "confidence": 0.95,
            },
        }
    )
    assert len(result["detections"]) == 2
    assert all(d["label"] == "A" for d in result["detections"])
    assert result["frameId"] == vision.capture({"deviceId": "dev"})["frameId"]
    assert not vision._pool
    manager.set_enabled("test-tool", False)
    with pytest.raises(PermissionError, match="disabled"):
        server.handlers["extension.call"]({"id": "test-tool", "method": "vision.matchTemplates", "params": {}})


def template(rank=14):
    glyph = np.full((24, 18, 3), 240, dtype=np.uint8)
    cv2.putText(glyph, "A", (1, 20), cv2.FONT_HERSHEY_SIMPLEX, 0.7, (10, 10, 10), 2)
    ok, png = cv2.imencode(".png", glyph)
    assert ok
    return {
        "id": f"rank-{rank}",
        "rank": rank,
        "width": 18,
        "height": 24,
        "imageBase64": base64.b64encode(png).decode(),
    }, glyph


def test_multiple_occurrences_full_frame_boxes_and_no_model_load(vision):  # noqa: F811
    item, glyph = template()
    frame = np.full((100, 200, 3), 180, dtype=np.uint8)
    frame[30:54, 100:118] = glyph
    frame[60:84, 150:168] = glyph
    vision.sessions.sessions["dev"].last_frame = frame
    result = vision.match_templates(
        {
            "deviceId": "dev",
            "templates": [item],
            "regions": [{"id": "hand", "x": 0.4, "y": 0.2, "width": 0.6, "height": 0.7}],
            "confidence": 0.95,
        }
    )
    assert result["frameId"] == vision.capture({"deviceId": "dev"})["frameId"]
    assert result["ambiguous"] == 0
    assert len(result["detections"]) == 2
    assert {(d["box"]["x"], d["box"]["y"]) for d in result["detections"]} == {(100, 30), (150, 60)}
    assert all(d["label"] == "A" and d["regionId"] == "hand" for d in result["detections"])
    assert not vision._pool


def test_competing_rank_ambiguity_drops_both_and_same_rank_deduplicates():
    item, glyph = template()
    other = {**item, "id": "other", "rank": 13}
    frame = np.full((60, 80, 3), 180, dtype=np.uint8)
    frame[10:34, 10:28] = glyph
    rois = [("hand", 0, 0, 1, 1)]
    result = match_frame(frame, [item, other], rois, 0.95)
    assert result["detections"] == [] and result["ambiguous"] == 1
    result = match_frame(frame, [item, {**item, "id": "duplicate"}], rois, 0.95)
    assert len(result["detections"]) == 1


@pytest.mark.parametrize(
    "change", [{"rank": 2}, {"width": 3000}, {"imageBase64": "bad"}, {"imageBase64": "A" * 65537}, {"width": 19}]
)
def test_invalid_template_bounds(change):
    item, _ = template()
    with pytest.raises(ValueError):
        decode_templates([{**item, **change}])


def test_empty_variance_and_precancel():
    ok, png = cv2.imencode(".png", np.zeros((10, 10), dtype=np.uint8))
    assert ok
    with pytest.raises(ValueError, match="detail"):
        decode_templates(
            [{"id": "flat", "rank": 14, "width": 10, "height": 10, "imageBase64": base64.b64encode(png).decode()}]
        )
    cancel = threading.Event()
    cancel.set()
    item, glyph = template()
    with pytest.raises(RuntimeError, match="cancelled"):
        match_frame(glyph, [item], [("hand", 0, 0, 1, 1)], 0.9, cancel)


@pytest.mark.parametrize("rank,label", [(17, "2"), (20, "小王"), (30, "大王")])
def test_canonical_special_ranks(rank, label):
    item, glyph = template(rank)
    result = match_frame(glyph, [item], [("hand", 0, 0, 1, 1)], 0.99)
    assert result["detections"][0]["label"] == label


@pytest.mark.parametrize("rank", [15, 16, 18, 31])
def test_reject_noncanonical_ranks(rank):
    item, _ = template(rank)
    with pytest.raises(ValueError, match="rank"):
        decode_templates([item])


def test_exact_marker_requires_pixel_identity_not_normalized_correlation(monkeypatch):
    from gamepilot.core.extensions import newtemplates

    item, glyph = template()
    frame = np.full((50, 90, 3), 250, dtype=np.uint8)
    frame[10:34, 5:23] = glyph
    frame[10:34, 55:73] = glyph + np.uint8(5)
    seen = []
    original = newtemplates.suppress

    def spy(candidates):
        seen.extend(candidates)
        return original(candidates)

    monkeypatch.setattr(newtemplates, "suppress", spy)
    result = match_frame(frame, [item], [("hand", 0, 0, 1, 1)], 0.99)
    assert len(result["detections"]) == 2
    assert next(d for d in seen if d["box"]["x"] == 5)["_exact"] is True
    assert next(d for d in seen if d["box"]["x"] == 55)["_exact"] is False
    assert all("_exact" not in d for d in result["detections"])


@pytest.mark.parametrize("mode", ["grayscale", "binary", None])
def test_grayscale_preserves_antialias_levels_without_thresholding(mode, monkeypatch):
    from gamepilot.core.extensions import newtemplates

    glyph = np.full((52, 38, 3), 240, dtype=np.uint8)
    cv2.putText(glyph, "A", (2, 43), cv2.FONT_HERSHEY_SIMPLEX, 1.3, (25, 25, 25), 2, cv2.LINE_AA)
    ok, png = cv2.imencode(".png", glyph)
    assert ok
    item = {"id": "AA", "rank": 14, "width": 38, "height": 52, "imageBase64": base64.b64encode(png).decode()}
    if mode is not None:
        item["mode"] = mode
    match = newtemplates.cv2.matchTemplate
    seen = []

    def spy(crop, target, method):
        assert crop.ndim == target.ndim == 2
        assert len(np.unique(target)) > 2
        assert np.array_equal(target, cv2.cvtColor(glyph, cv2.COLOR_BGR2GRAY))
        seen.append(True)
        return match(crop, target, method)

    def no_threshold(*args, **kwargs):
        raise AssertionError("Grayscale matching must not binarize pixels")

    monkeypatch.setattr(newtemplates.cv2, "matchTemplate", spy)
    monkeypatch.setattr(newtemplates.cv2, "threshold", no_threshold)
    result = match_frame(glyph, [item], [("hand", 0, 0, 1, 1)], 0.99)
    assert len(seen) == 1
    assert len(result["detections"]) == 1
    assert result["detections"][0]["confidence"] == pytest.approx(1)


def test_search_budget_fails_atomically(monkeypatch):
    from gamepilot.core.extensions import newtemplates

    item, glyph = template()
    monkeypatch.setattr(newtemplates, "MAX_SEARCH_PIXELS", 1)
    with pytest.raises(ValueError, match="search budget"):
        match_frame(glyph, [item], [("hand", 0, 0, 1, 1)], 0.9)


@pytest.mark.parametrize("background", [0, 60, 180, 240])
@pytest.mark.parametrize("mode,expected", [("grayscale", 2), ("binary", 2), ("color", 1)])
def test_grayscale_ignores_ink_color_and_color_preserves_it(mode, expected, background):
    item, black = template()
    red = black.copy()
    red[black[:, :, 0] < 100] = (10, 10, 220)
    ok, png = cv2.imencode(".png", red)
    assert ok
    item.update(mode=mode, imageBase64=base64.b64encode(png).decode())
    frame = np.full((70, 100, 3), background, dtype=np.uint8)
    frame[20:44, 10:28] = black
    frame[20:44, 60:78] = red
    result = match_frame(frame, [item], [("hand", 0, 0, 1, 1)], 0.95)
    assert len(result["detections"]) == expected
    if mode == "color":
        assert result["detections"][0]["box"]["x"] == 60


def test_default_joker_mode_distinguishes_identical_shape_colors():
    black_item, black = template(20)
    red = black.copy()
    red[black[:, :, 0] < 100] = (10, 10, 220)
    ok, png = cv2.imencode(".png", red)
    assert ok
    red_item = {**black_item, "id": "red-joker", "rank": 30, "imageBase64": base64.b64encode(png).decode()}
    frame = np.full((70, 100, 3), 240, dtype=np.uint8)
    frame[20:44, 10:28] = black
    frame[20:44, 60:78] = red
    result = match_frame(frame, [black_item, red_item], [("hand", 0, 0, 1, 1)], 0.95)
    assert {(item["label"], item["box"]["x"]) for item in result["detections"]} == {("小王", 10), ("大王", 60)}
    assert result["ambiguous"] == 0


def test_normalized_storage_preserves_source_match_dimensions_and_overlapping_regions(vision):  # noqa: F811
    item, glyph = template()
    planted = cv2.resize(glyph, (36, 48), interpolation=cv2.INTER_LINEAR)
    item.update(mode="color", matchWidth=36, matchHeight=48)
    frame = np.full((100, 200, 3), 240, dtype=np.uint8)
    frame[20:68, 30:66] = planted
    vision.sessions.sessions["dev"].last_frame = frame
    result = vision.match_templates(
        {
            "deviceId": "dev",
            "templates": [item],
            "confidence": 0.99,
            "regions": [{"id": ident, "x": 0, "y": 0, "width": 1, "height": 1} for ident in ("hand", "self")],
        }
    )
    assert len(result["detections"]) == 2
    assert {d["regionId"] for d in result["detections"]} == {"hand", "self"}
    assert all(d["box"] == {"x": 30, "y": 20, "width": 36, "height": 48} for d in result["detections"])


@pytest.mark.parametrize("size", [(2, 2), (300, 12)])
def test_templates_no_longer_have_manual_eight_to_256_size_barrier(size):
    width, height = size
    pixels = np.full((height, width, 3), 240, dtype=np.uint8)
    pixels[:, : max(1, width // 2)] = 10
    ok, png = cv2.imencode(".png", pixels)
    assert ok
    assert decode_templates(
        [
            {
                "id": "any-size",
                "rank": 14,
                "width": width,
                "height": height,
                "imageBase64": base64.b64encode(png).decode(),
            }
        ]
    )


@pytest.mark.parametrize(
    "change", [{"matchWidth": 5}, {"matchWidth": 0, "matchHeight": 20}, {"matchWidth": 8193, "matchHeight": 20}]
)
def test_match_dimension_limits(change):
    item, _ = template()
    with pytest.raises(ValueError, match="dimensions"):
        decode_templates([{**item, **change}])


def test_recorded_template_matches_only_original_size_not_smaller_regions():
    glyph = np.full((60, 40, 3), 240, dtype=np.uint8)
    cv2.putText(glyph, "A", (3, 49), cv2.FONT_HERSHEY_SIMPLEX, 1.6, (10, 10, 10), 3)
    ok, png = cv2.imencode(".png", glyph)
    assert ok
    item = {"id": "hand-A", "rank": 14, "width": 40, "height": 60, "imageBase64": base64.b64encode(png).decode()}
    frame = np.full((240, 400, 3), 240, dtype=np.uint8)
    rois = []
    for index, (region, scale) in enumerate((("hand", 1), ("up", 0.4), ("down", 0.6), ("bottom", 0.35))):
        width, height = round(40 * scale), round(60 * scale)
        frame[20 : 20 + height, index * 100 + 20 : index * 100 + 20 + width] = cv2.resize(
            glyph, (width, height), interpolation=cv2.INTER_AREA if scale < 1 else cv2.INTER_LINEAR
        )
        rois.append((region, index / 4, 0, 0.25, 1))
    result = match_frame(frame, [item], rois, 0.95)
    assert {d["regionId"] for d in result["detections"]} == {"hand"}
    assert len(result["detections"]) == 1
    assert result["ambiguous"] == 0


def test_obsolete_scale_options_never_enable_smaller_size_search():
    glyph = np.full((60, 40, 3), 240, dtype=np.uint8)
    cv2.putText(glyph, "A", (3, 49), cv2.FONT_HERSHEY_SIMPLEX, 1.6, (10, 10, 10), 3)
    ok, png = cv2.imencode(".png", glyph)
    assert ok
    item = {"id": "A", "rank": 14, "width": 40, "height": 60, "imageBase64": base64.b64encode(png).decode()}
    frame = np.full((100, 100, 3), 240, dtype=np.uint8)
    frame[20:57, 30:55] = cv2.resize(glyph, (25, 37), interpolation=cv2.INTER_AREA)
    item["matching"] = {"confidence": 0.8, "dedupIou": 0.3, "scaleMin": 0.3, "scaleMax": 1.6, "scaleStep": 0.1}
    result = match_frame(frame, [item], [("up", 0, 0, 1, 1)], 0.8)
    assert result == {"detections": [], "ambiguous": 0}


def test_bound_template_groups_filter_before_cross_rank_ambiguity():
    item, glyph = template()
    frame = np.full((80, 160, 3), 240, dtype=np.uint8)
    frame[20:44, 10:28] = glyph
    frame[20:44, 100:118] = glyph
    templates = [{**item, "regionIds": ["hand"]}, {**item, "id": "bottom-K", "rank": 13, "regionIds": ["bottom"]}]
    result = match_frame(frame, templates, [("hand", 0, 0, 0.5, 1), ("bottom", 0.5, 0, 0.5, 1)], 0.99)
    assert {(d["regionId"], d["label"]) for d in result["detections"]} == {("hand", "A"), ("bottom", "K")}
    assert result["ambiguous"] == 0


def test_explicit_unbound_template_skips_work_and_missing_binding_matches_all(monkeypatch):
    from gamepilot.core.extensions import newtemplates

    item, glyph = template()
    monkeypatch.setattr(newtemplates, "MAX_SEARCH_PIXELS", 0)
    assert match_frame(glyph, [{**item, "regionIds": []}], [("hand", 0, 0, 1, 1)], 0.8) == {
        "detections": [],
        "ambiguous": 0,
    }
    with pytest.raises(ValueError, match="search budget"):
        match_frame(glyph, [item], [("hand", 0, 0, 1, 1)], 0.8)


@pytest.mark.parametrize(
    "region_ids", ["hand", None, ["unknown"], ["hand", "hand"], ["hand", "self", "up", "down", "bottom", "hand"]]
)
def test_invalid_template_region_bindings(region_ids):
    item, _ = template()
    with pytest.raises(ValueError, match="regionIds"):
        decode_templates([{**item, "regionIds": region_ids}])


def test_invalid_mode_rejected():
    item, _ = template()
    with pytest.raises(ValueError, match="mode"):
        decode_templates([{**item, "mode": "arbitrary"}])


def test_three_raw_png_card_ranks_with_six_alias_templates_yield_exactly_three_cards():
    frame = np.full((100, 240, 3), 240, dtype=np.uint8)
    templates = []
    for index, (label, rank) in enumerate((("A", 14), ("K", 13), ("Q", 12))):
        glyph = np.full((52, 32, 3), 240, dtype=np.uint8)
        cv2.putText(glyph, label, (1, 39), cv2.FONT_HERSHEY_SIMPLEX, 1.1, (10, 10, 10), 2)
        frame[20:72, 15 + index * 75 : 47 + index * 75] = glyph
        ok, png = cv2.imencode(".png", glyph)
        assert ok
        for alias in range(2):
            templates.append(
                {
                    "id": f"{label}-{alias}",
                    "rank": rank,
                    "width": 32,
                    "height": 52,
                    "imageBase64": base64.b64encode(png).decode(),
                    "regionIds": ["bottom"],
                    "matching": {
                        "confidence": 0.8,
                        "scaleMin": 0.8,
                        "scaleMax": 1.2,
                        "scaleStep": 0.1,
                        "dedupIou": 0.3,
                    },
                }
            )
    result = match_frame(frame, templates, [("bottom", 0, 0, 1, 1)], 0.8)
    assert len(result["detections"]) == 3
    assert result["ambiguous"] == 0
    assert {d["label"] for d in result["detections"]} == {"A", "K", "Q"}
    for detection in result["detections"]:
        index = {"A": 0, "K": 1, "Q": 2}[detection["label"]]
        assert detection["box"] == {"x": 15 + index * 75, "y": 20, "width": 32, "height": 52}


def test_per_template_matching_overrides_global_confidence_and_scale(monkeypatch):
    from gamepilot.core.extensions import newtemplates

    item, glyph = template()
    item["matching"] = {"confidence": 0.8, "scaleMin": 1, "scaleMax": 1, "scaleStep": 0.1, "dedupIou": 0.3}

    def scores(crop, image, method):
        result = np.full((crop.shape[0] - image.shape[0] + 1, crop.shape[1] - image.shape[1] + 1), -1, dtype=np.float32)
        result[0, 0] = 0.85
        return result

    monkeypatch.setattr(newtemplates.cv2, "matchTemplate", scores)
    result = match_frame(glyph, [item], [("hand", 0, 0, 1, 1)], 0.95)
    assert len(result["detections"]) == 1
    assert result["detections"][0]["confidence"] == pytest.approx(0.85)
    assert result["detections"][0]["box"]["width"] == 18
    assert not any(key.startswith("_") for key in result["detections"][0])


def test_expired_time_budget_never_returns_partial_detections(monkeypatch):
    from gamepilot.core.extensions import newtemplates

    item, glyph = template()
    monkeypatch.setattr(newtemplates, "MATCH_TIMEOUT_SECONDS", -1)
    with pytest.raises(ValueError, match="time budget"):
        match_frame(glyph, [item], [("hand", 0, 0, 1, 1)], 0.8)


def test_decoded_png_dimensions_checked_before_decode():
    import struct

    item, _ = template()
    data = bytearray(base64.b64decode(item["imageBase64"]))
    data[16:24] = struct.pack(">II", 1000000, 1000000)
    item["imageBase64"] = base64.b64encode(data).decode()
    with pytest.raises(ValueError, match="dimension-matched"):
        decode_templates([item])
