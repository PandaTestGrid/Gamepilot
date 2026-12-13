import base64
import io

import numpy as np
import pytest
from PIL import Image

from gamepilot.nav import image_edit, store
from gamepilot.nav.image_ocr import MapOcrJobs


def test_real_pixels_crop_flip_rotate_and_neutral():
    image = np.arange(4 * 6 * 3, dtype=np.uint8).reshape(4, 6, 3)
    assert np.array_equal(image_edit.render(image), image)
    result = image_edit.render(image, {"crop": [1, 1, 3, 2], "flipX": True, "flipY": True, "rotate": 90})
    expected = np.rot90(image[1:3, 1:4][::-1, ::-1], -1)
    assert np.array_equal(result, expected)
    assert np.array_equal(image, np.arange(72, dtype=np.uint8).reshape(4, 6, 3))


@pytest.mark.parametrize("key", ["brightness", "contrast", "grayscale", "threshold"])
def test_removed_image_adjustments_are_rejected(key):
    with pytest.raises(ValueError, match="未知的图片编辑参数"):
        image_edit.render(np.zeros((4, 4, 3), np.uint8), {key: 0})


@pytest.mark.parametrize("edits", [{"rotate": True}, {"rotate": 45}, {"flipX": 1}, {"crop": [0, 0, 8, 8]}, {"crop": [0., 0, 1, 1]}, {"brightness": float("nan")}, {"contrast": 101}, {"threshold": None}, {"unknown": 1}])
def test_invalid_edits(edits):
    with pytest.raises(ValueError):
        image_edit.render(np.zeros((4, 4, 3), np.uint8), edits)


def test_preview_native_dimensions_separate_from_preview():
    payload = image_edit.preview(np.zeros((800, 2000, 3), np.uint8))
    assert (payload["width"], payload["height"]) == (2000, 800)
    assert (payload["previewWidth"], payload["previewHeight"]) == (1600, 640)
    decoded = Image.open(io.BytesIO(base64.b64decode(payload["image"].split(",")[1])))
    assert decoded.size == (1600, 640)


@pytest.mark.parametrize("fmt", ["png", "jpg", "pdf"])
def test_export_native_unicode_atomic_and_overwrite(tmp_path, fmt):
    image = np.zeros((83, 127, 3), np.uint8)
    target = tmp_path / f"地图.{fmt}"
    image_edit.export_image(image, str(target), fmt)
    if fmt == "pdf":
        assert target.read_bytes().startswith(b"%PDF-")
        assert b"/Width 127" in target.read_bytes() and b"/Height 83" in target.read_bytes()
    else:
        with Image.open(target) as decoded:
            assert decoded.size == (127, 83)
    with pytest.raises(ValueError, match="确认覆盖"):
        image_edit.export_image(image, str(target), fmt)
    image_edit.export_image(image, str(target), fmt, overwrite=True)
    assert not list(tmp_path.glob(".gamepilot-export-*"))


def test_export_rejects_internal_and_invalid_paths(tmp_path, monkeypatch):
    root = tmp_path / "maps"
    root.mkdir()
    monkeypatch.setattr(store, "maps_root", lambda: root)
    image = np.zeros((4, 4, 3), np.uint8)
    for path in ("relative.png", str(root / "map.png"), str(tmp_path / "bad.exe"), str(tmp_path / "absent" / "a.png")):
        with pytest.raises(ValueError):
            image_edit.export_image(image, path, "png", overwrite=True)
    source = root / "map.png"
    source.write_bytes(b"original")
    alias = tmp_path / "alias.png"
    try:
        alias.symlink_to(source)
    except OSError:
        pytest.skip("symlink unavailable")
    with pytest.raises(ValueError):
        image_edit.export_image(image, str(alias), "png", overwrite=True)
    assert source.read_bytes() == b"original"


def test_map_ocr_uses_independent_manager_map_input_and_poll(monkeypatch):
    from gamepilot.core.ocr import OCR_MANAGER
    jobs = MapOcrJobs()
    assert jobs.manager is not OCR_MANAGER
    monkeypatch.setattr(jobs.manager, "is_downloaded", lambda: True)
    captured = {}
    def begin(frame, rect, **kwargs):
        captured.update(frame=frame, rect=rect, callback=kwargs["on_complete"])
        return {"accepted": True}
    monkeypatch.setattr(jobs.manager, "begin_recognize", begin)
    image = np.full((100, 3000, 3), 43, np.uint8)
    events = []
    result = jobs.start("map-id", image, lambda *args: events.append(args))
    assert result["inputWidth"] == 2048 and result["width"] == 3000
    assert captured["frame"].image_size == (2048, 68)
    assert np.all(captured["frame"].image == 43)
    with pytest.raises(ValueError, match="正在进行"):
        jobs.start("other", image, lambda *args: None)
    captured["callback"]({"text": "地图文字", "score": .9, "items": [], "cancelled": False})
    status = jobs.status(result["jobId"])
    assert status["state"] == "completed" and status["result"]["text"] == "地图文字"
    assert events[0][0] == "nav.image.ocr.result"
    with pytest.raises(ValueError):
        jobs.cancel("unknown")
    pending = jobs.start("map-id", image, lambda *args: None)
    def cancel_own():
        captured["callback"]({"text": "", "score": 0, "items": [], "cancelled": True})
    monkeypatch.setattr(jobs.manager, "cancel_recognize", cancel_own)
    assert jobs.cancel(pending["jobId"])["state"] == "cancelled"
    monkeypatch.setattr(jobs.manager, "is_downloaded", lambda: False)
    with pytest.raises(ValueError, match="模型未就绪"):
        jobs.start("map-id", image, lambda *args: None)
