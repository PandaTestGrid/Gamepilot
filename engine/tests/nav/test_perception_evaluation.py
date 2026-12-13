"""Replay scoring is deterministic, group-isolated and never rewards rejection."""
from __future__ import annotations

import base64
import importlib.util
import json
from pathlib import Path

import cv2
import numpy as np
import pytest

from gamepilot.nav.perception_evaluation import evaluate


def case(case_id="one", group="capture-a", status="matched", angle=0):
    return {"id": case_id, "group": group, "image": np.zeros((40, 60, 3), np.uint8),
            "expected": {"status": status, "center": [20, 15], "angle": angle}}


def found(center=(20, 15), angle=0):
    candidate = {"sampleId": "s1", "center": list(center), "angle": angle}
    return {"status": "matched", "selected": candidate, "candidates": [candidate]}


def test_metrics_classifications_rejections_unknown_and_latency():
    cases = [case(str(i), "holdout" if i > 3 else "reference") for i in range(8)]
    cases[4]["expected"]["status"] = "not_found"
    cases[5]["expected"]["status"] = "not_found"
    cases[6]["expected"]["status"] = "unknown"
    cases[7]["expected"].pop("angle")
    outputs = iter([found(angle=359), {"status": "ambiguous"}, found(center=(50, 15)),
                    found(angle=180), found(), {"status": "not_found"}, found(), found()])
    # Exactly 2ms observed for each frame: no hardware-dependent timing assertions.
    ticks = iter([value for i in range(8) for value in (i, i + .002)])
    report = evaluate(cases, {}, observer=lambda *_: next(outputs), clock=lambda: next(ticks),
                      holdout_groups=["holdout"], settings={"mode": "explicit"})
    summary = report["summary"]
    assert summary["counts"] == {"true_positive": 2, "false_negative": 1, "wrong_identity": 1,
                                 "wrong_direction": 1, "false_positive": 1,
                                 "correct_rejection": 1, "unknown": 1}
    assert summary["angleEvaluated"] == 2 and summary["reversed"] == 1
    assert summary["reversalRate"] == .5
    assert summary["angleErrorDegrees"]["p50"] == 90.5
    assert summary["latencyMilliseconds"]["p95"] == pytest.approx(2)
    assert report["cases"][1]["centerError"] is None
    assert report["cases"][2]["angleError"] is None
    assert report["cases"][6]["classification"] == "unknown"
    assert report["cases"][7]["angleError"] is None
    assert report["groups"]["holdout"]["cases"] == 4
    assert report["splits"]["holdout"]["cases"] == 4
    assert report["cases"][0]["candidates"][0]["center"] == [20, 15]
    assert report["settings"] == {"mode": "explicit"}
    json.dumps(report, allow_nan=False)


def test_rejected_positive_never_zero_error_success():
    report = evaluate([case()], {}, observer=lambda *_: {"status": "not_found"})
    assert report["summary"]["accuracy"] == 0
    assert report["summary"]["missRate"] == 1
    assert report["summary"]["centerErrorPixels"] == {"p50": None, "p95": None}


def test_errors_are_evidence_not_correct_rejections():
    def broken(*_):
        raise ValueError("budget exceeded")
    report = evaluate([case(status="not_found")], {}, observer=broken)
    assert report["summary"]["errors"] == 1
    assert report["summary"]["accuracy"] == 0
    assert "budget exceeded" in report["cases"][0]["error"]


@pytest.mark.parametrize("change", [
    lambda c: c.update(id=""), lambda c: c.update(group=""),
    lambda c: c.update(image=np.zeros((2, 2), np.uint8)),
    lambda c: c["expected"].update(center=[float("inf"), 0]),
    lambda c: c["expected"].update(angle=float("nan")),
    lambda c: c["expected"].update(status="ambiguous"),
])
def test_invalid_inputs_rejected_before_observation(change):
    item = case()
    change(item)
    with pytest.raises(ValueError):
        evaluate([item], {}, observer=lambda *_: pytest.fail("must not observe invalid input"))


def test_duplicate_groups_split_validation_and_settings():
    with pytest.raises(ValueError, match="duplicate"):
        evaluate([case(), case()], {})
    with pytest.raises(ValueError, match="unknown group"):
        evaluate([case()], {}, holdout_groups=["missing"])
    with pytest.raises(ValueError, match="settings"):
        evaluate([case()], {}, settings={"value": float("inf")})


def test_input_budgets_and_invalid_observer_evidence(monkeypatch):
    from gamepilot.nav import perception_evaluation as evaluation
    monkeypatch.setattr(evaluation, "MAX_CASES", 1)
    with pytest.raises(ValueError, match="count budget"):
        evaluate([case("a"), case("b")], {})
    monkeypatch.setattr(evaluation, "MAX_CASE_PIXELS", 10)
    with pytest.raises(ValueError, match="pixel budget"):
        evaluate([case()], {})
    monkeypatch.setattr(evaluation, "MAX_CASE_PIXELS", 10000)
    report = evaluate([case()], {}, observer=lambda *_: found(center=(float("nan"), 2)))
    assert report["summary"]["errors"] == 1
    assert report["summary"]["accuracy"] == 0


def test_real_matcher_unconfigured_without_training():
    report = evaluate([case(status="not_found")], {"activeTargetId": None, "targets": []})
    assert report["cases"][0]["status"] == "unconfigured"
    assert report["cases"][0]["classification"] == "correct_rejection"


def test_real_matcher_textured_sample_pixel_coordinates():
    image = np.full((41, 49, 3), 30, np.uint8)
    image[9:32, 11:38] = np.random.default_rng(4).integers(40, 240, (23, 27, 1), dtype=np.uint8)
    ok, encoded = cv2.imencode(".png", image)
    assert ok
    sample = {"id": "s1", "image": "data:image/png;base64," + base64.b64encode(encoded).decode(),
              "width": 49, "height": 41,
              "polygon": [[11 / 48, 9 / 40], [37 / 48, 9 / 40], [37 / 48, 31 / 40], [11 / 48, 31 / 40]],
              "center": [24 / 48, 20 / 40], "tip": [24 / 48, 2 / 40]}
    profile = {"activeTargetId": "player", "targets": [{"id": "player", "samples": [sample]}]}
    frame = np.full((140, 190, 3), 30, np.uint8)
    frame[40:81, 50:99] = image
    item = {"id": "real", "group": "synthetic", "image": frame,
            "expected": {"status": "matched", "center": [74, 60], "angle": 0}}
    report = evaluate([item], profile)
    assert report["cases"][0]["classification"] == "true_positive"
    assert report["cases"][0]["centerError"] < 2
    assert report["cases"][0]["angleError"] < 2
    assert report["cases"][0]["candidates"][0]["center"][0] > 1


def cli_module():
    path = Path(__file__).parents[2] / "tools" / "evaluate_navigation.py"
    spec = importlib.util.spec_from_file_location("evaluate_navigation", path)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def manifest(tmp_path, image="frame.png"):
    ok, data = cv2.imencode(".png", np.zeros((20, 30, 3), np.uint8))
    assert ok
    (tmp_path / "frame.png").write_bytes(data.tobytes())
    document = {"profile": {"activeTargetId": None, "targets": []},
                "cases": [{"id": "frame-1", "group": "capture-1", "image": image,
                           "expected": {"status": "not_found"}}]}
    path = tmp_path / "manifest.json"
    path.write_text(json.dumps(document), encoding="utf-8")
    return path


def test_manifest_symlink_escape_rejected(tmp_path):
    root = tmp_path / "dataset"
    root.mkdir()
    outside = tmp_path / "outside.png"
    outside.write_bytes(b"not read")
    link = root / "escape.png"
    try:
        link.symlink_to(outside)
    except OSError:
        pytest.skip("symlink creation unavailable on host")
    with pytest.raises(ValueError, match="escapes"):
        cli_module().run_manifest(manifest(root, "escape.png"))


def test_cli_explicit_manifest_evidence_and_output(tmp_path):
    module = cli_module()
    path = manifest(tmp_path)
    output = tmp_path / "report.json"
    assert module.main([str(path), "--output", str(output)]) == 0
    report = json.loads(output.read_text(encoding="utf-8"))
    assert report["summary"]["cases"] == 1
    assert report["evidence"]["frames"][0]["image"] == "frame.png"
    assert len(report["evidence"]["frames"][0]["sha256"]) == 64
    with pytest.raises(SystemExit):
        module.main([str(path), "--output", str(output)])


@pytest.mark.parametrize("image", ["../outside.png", "frame.jpg", "/absolute.png", "C:\\private.png"])
def test_manifest_path_escape_and_non_png_rejected(tmp_path, image):
    with pytest.raises((ValueError, FileNotFoundError)):
        cli_module().run_manifest(manifest(tmp_path, image))
