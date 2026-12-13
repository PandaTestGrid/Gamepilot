"""Saved-map continuation preserves native coverage and only commits verified captures."""

from types import SimpleNamespace

import numpy as np
import pytest

from gamepilot.nav import map_coverage, store
from gamepilot.nav.canvas import Canvas
from gamepilot.nav.scan import ScanSession
from gamepilot.nav.stitcher import Outcome, Stitcher
from gamepilot.rpc import nav
from gamepilot.rpc.nav_scan_save import save_result


def texture(seed=7, width=400, height=300):
    return np.random.default_rng(seed).integers(1, 256, (height, width, 3), dtype=np.uint8)


@pytest.fixture(autouse=True)
def isolated_config(monkeypatch, tmp_path):
    monkeypatch.setenv("GAMEPILOT_CONFIG_DIR", str(tmp_path))


def test_seed_has_no_capture_geometry_and_failure_never_writes():
    image = texture()
    stitcher = Stitcher()
    stitcher.seed(image, np.ones(image.shape[:2], bool))
    before = stitcher.image()
    assert stitcher.frame_rect is None
    assert stitcher.last_reference is None
    assert stitcher.feed(texture(19, 120, 100)) is Outcome.UNALIGNED
    np.testing.assert_array_equal(stitcher.image(), before)
    assert stitcher.placed == 0
    assert stitcher._frame_size is None
    # Retry can establish actual live frame size, far from origin.
    assert stitcher.feed(image[170:270, 260:380]) is Outcome.PLACED
    assert stitcher.frame_rect == (260, 170, 120, 100)


def test_negative_growth_preserves_original_pixels_and_holes():
    world = texture(width=360, height=260)
    image = world[60:240, 80:320].copy()
    coverage = np.ones(image.shape[:2], bool)
    coverage[110:125, 130:150] = False
    image[~coverage] = 0
    stitcher = Stitcher()
    stitcher.seed(image, coverage)
    assert stitcher.feed(world[30:170, 40:240]) is Outcome.PLACED
    assert stitcher.origin == (-40, -30)
    output = stitcher.image()[30:210, 40:280]
    np.testing.assert_array_equal(output[coverage], image[coverage])
    assert not stitcher.coverage()[140:155, 170:190].any()


def test_mask_roundtrip_keeps_observed_black_and_unknown_nonblack():
    image = texture(width=120, height=100)
    image[10:20, 20:30] = 0
    mask = np.ones(image.shape[:2], bool)
    mask[40:50, 50:60] = False
    saved = store.create_from_image("scan", image, coverage=mask)
    loaded, coverage = store.load_scan_seed(saved.id, "default")
    np.testing.assert_array_equal(loaded, image)
    np.testing.assert_array_equal(coverage, mask)


def test_legacy_nonblack_fallback_is_conservative_and_does_not_modify_source():
    image = texture(width=120, height=100)
    image[10:20, 20:30] = 0
    saved = store.create_from_image("legacy", image)
    directory = store.map_directory(saved.id)
    before = (directory / store.META_NAME).read_bytes()
    _, mask = store.load_scan_seed(saved.id, "default")
    np.testing.assert_array_equal(mask, image.any(axis=2))
    assert not (directory / map_coverage.COVERAGE_NAME).exists()
    assert (directory / store.META_NAME).read_bytes() == before
    (directory / map_coverage.COVERAGE_NAME).write_bytes(b"broken")
    with pytest.raises(ValueError, match="掩码"):
        store.load_scan_seed(saved.id, "default")


def test_canvas_seed_mask_is_exact():
    image = texture(width=120, height=100)
    mask = np.zeros(image.shape[:2], bool)
    mask[10:50, 20:80] = True
    canvas = Canvas()
    canvas.seed(image, mask)
    np.testing.assert_array_equal(canvas.coverage(), mask)
    np.testing.assert_array_equal(canvas.image(), image)


def test_seed_preview_does_not_wait_for_display_and_save_is_new_map():
    world = texture()
    original = store.create_from_image("original", world)
    store.save_patch(original.id, {"waypoints": [{"x": 40, "y": 50}], "processing": {"invert": True}})
    directory = store.map_directory(original.id)
    before = {p.name: p.read_bytes() for p in directory.iterdir()}
    source = SimpleNamespace(last_frame=world[100:220, 200:360].copy())
    session = ScanSession(source, (0., 0., 1., 1.), wait_for_display=True)
    image, mask = store.load_scan_seed(original.id, "default")
    session.seed(original.id, image, mask)
    assert session.snapshot()["preview"] is not None
    assert session.snapshot()["placed"] == 0
    assert session.snapshot()["frameRect"] is None
    assert session._consume_once()  # No seed-preview ack required.
    assert session.snapshot()["placed"] == 1
    result = save_result(session, "continued", lambda *_: {}, lambda: None)
    assert result["map"]["id"] != original.id
    assert {p.name: p.read_bytes() for p in directory.iterdir()} == before
    _, output_mask = store.load_scan_seed(result["map"]["id"], "default")
    np.testing.assert_array_equal(output_mask, mask)


def test_unlocalized_scan_cannot_persist_any_map():
    original = store.create_from_image("original", texture())
    source = SimpleNamespace(last_frame=texture(22, 120, 100))
    session = ScanSession(source, (0., 0., 1., 1.))
    session.seed(original.id, *store.load_scan_seed(original.id, "default"))
    assert session._consume_once()
    with pytest.raises(ValueError, match="定位"):
        save_result(session, "failed", lambda *_: {}, lambda: None)
    assert len(store.list_maps()) == 1


def test_rpc_does_not_attach_different_pending_scan(monkeypatch):
    original = store.create_from_image("original", texture())
    pending = SimpleNamespace(device_id="d", project_id="default", base_map_id=None)
    monkeypatch.setattr(nav, '_SCANS', {'pending': pending})
    methods = {}
    server = SimpleNamespace(method=lambda name: lambda fn: methods.setdefault(name, fn))
    nav.register(server, SimpleNamespace(get=lambda _: pytest.fail("must not start")))
    with pytest.raises(ValueError, match="未保存"):
        methods['nav.scan.start']({'deviceId': 'd', 'baseMapId': original.id})


def test_rpc_rejects_cross_project_seed_before_start():
    from gamepilot.nav import projects

    other = projects.create("other")["id"]
    original = store.create_from_image("original", texture(), project_id=other)
    methods = {}
    server = SimpleNamespace(method=lambda name: lambda fn: methods.setdefault(name, fn))
    nav.register(server, SimpleNamespace(get=lambda _: pytest.fail("must validate before device")))
    with pytest.raises(ValueError, match="项目"):
        methods["nav.scan.start"]({"deviceId": "d", "projectId": "default", "baseMapId": original.id,
                                   "roi": [0, 0, 1, 1]})
