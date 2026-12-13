"""Annotation saves scale image work with source frames, not annotation boxes."""

from __future__ import annotations

import base64
import builtins
from pathlib import Path
from unittest.mock import patch

import cv2
import numpy as np
import pytest

from gamepilot.core import workflow_annotations as annotations


def image_url(value: int = 100, extension: str = ".png") -> str:
    ok, data = cv2.imencode(extension, np.full((24, 32, 3), value, np.uint8))
    assert ok
    return f"data:image/{extension[1:]};base64," + base64.b64encode(data).decode("ascii")


def marks(*images: str) -> list[dict]:
    return [{"rect": [0.1, 0.2, 0.3, 0.4], "image": image, "id": str(index)} for index, image in enumerate(images)]


def test_save_processes_each_unique_source_once_and_does_not_reload(tmp_path: Path) -> None:
    first, second = image_url(), image_url(200, ".jpg")
    items = marks(first, first, second, first, second)
    with (
        patch.object(annotations.cv2, "imdecode", wraps=cv2.imdecode) as decode,
        patch.object(annotations.cv2, "imencode", wraps=cv2.imencode) as encode,
        patch.object(annotations.hashlib, "sha256", wraps=annotations.hashlib.sha256) as digest,
        patch.object(annotations.base64, "b64decode", wraps=base64.b64decode) as decode64,
        patch.object(annotations.base64, "b64encode", wraps=base64.b64encode) as encode64,
        patch.object(annotations, "read_document", wraps=annotations.read_document) as read,
        patch.object(annotations, "load", side_effect=AssertionError("save must not reload")),
    ):
        saved = annotations.save(str(tmp_path), "owner", items)
    assert decode.call_count == encode.call_count == digest.call_count == 2
    assert decode64.call_count == encode64.call_count == 2
    assert read.call_count == 1
    assert saved == annotations.load(str(tmp_path), "owner")
    assert saved["count"] == 5
    assert len(list((tmp_path / "annotations").glob("*.png"))) == 2
    assert saved["annotations"][0]["image"] is saved["annotations"][1]["image"]
    assert all(entry["width"] == 32 and entry["height"] == 24 for entry in saved["annotations"])


def test_metadata_response_omits_images_and_skips_serialization(tmp_path: Path) -> None:
    items = marks(image_url(), image_url())
    with (
        patch.object(annotations.base64, "b64encode", side_effect=AssertionError("no response images")),
        patch.object(annotations, "load", side_effect=AssertionError("no reload")),
    ):
        saved = annotations.save(str(tmp_path), "owner", items, include_images=False)
    document = annotations.read_document(str(tmp_path))
    assert saved == {"label": "owner", "annotations": document["groups"]["owner"], "count": 2}
    assert all("image" not in entry for entry in saved["annotations"])
    assert all(
        entry["image"].startswith("data:image/png;base64,")
        for entry in annotations.load(str(tmp_path), "owner")["annotations"]
    )


def test_unchanged_save_does_not_rewrite_manifest_or_assets(tmp_path: Path) -> None:
    items = marks(image_url())
    saved = annotations.save(str(tmp_path), "owner", items)
    with (
        patch.object(annotations, "_write_document", side_effect=AssertionError("unchanged manifest")),
        patch.object(annotations.os, "replace", side_effect=AssertionError("unchanged assets")),
    ):
        assert annotations.save(str(tmp_path), "owner", saved["annotations"]) == saved
    # A changed rectangle updates only the manifest, never its existing image.
    items[0]["rect"] = [0, 0, 0.2, 0.2]
    with patch.object(annotations.os, "replace", wraps=annotations.os.replace) as replace:
        annotations.save(str(tmp_path), "owner", items)
    assert replace.call_count == 1
    assert Path(replace.call_args.args[1]) == tmp_path / "annotations.json"


def test_missing_asset_is_restored_even_when_manifest_is_unchanged(tmp_path: Path) -> None:
    saved = annotations.save(str(tmp_path), "owner", marks(image_url()))
    path = tmp_path / saved["annotations"][0]["template"]
    content = path.read_bytes()
    path.unlink()
    with patch.object(annotations, "_write_document", side_effect=AssertionError("unchanged manifest")):
        assert annotations.save(str(tmp_path), "owner", saved["annotations"]) == saved
    assert path.read_bytes() == content


def test_load_reads_and_encodes_each_shared_asset_once(tmp_path: Path) -> None:
    first, second = image_url(), image_url(200)
    saved = annotations.save(str(tmp_path), "owner", marks(first, first, second, second))
    with (
        patch.object(builtins, "open", wraps=builtins.open) as opened,
        patch.object(annotations.base64, "b64encode", wraps=base64.b64encode) as encode,
    ):
        loaded = annotations.load(str(tmp_path), "owner")
    assert loaded == saved
    assert sum(call.args[1:] == ("rb",) for call in opened.call_args_list) == 2
    assert encode.call_count == 2


def test_validation_failure_does_not_publish_any_prepared_assets(tmp_path: Path) -> None:
    items = marks(image_url(), "data:image/png;base64,not-valid")
    with pytest.raises(ValueError, match="无法解码"):
        annotations.save(str(tmp_path), "owner", items)
    assert list(tmp_path.iterdir()) == []


@pytest.mark.parametrize("failed_asset", [True, False])
def test_replace_failure_keeps_previous_document_and_cleans_temporary_files(tmp_path: Path, failed_asset: bool) -> None:
    original = annotations.save(str(tmp_path), "owner", marks(image_url()))
    before = (tmp_path / "annotations.json").read_bytes()
    replace = annotations.os.replace

    def fail(source: str, target: str) -> None:
        if target.endswith(".png") == failed_asset:
            raise OSError("injected atomic replace failure")
        replace(source, target)

    with (
        patch.object(annotations.os, "replace", side_effect=fail),
        pytest.raises(OSError, match="injected atomic replace failure"),
    ):
        annotations.save(str(tmp_path), "owner", marks(image_url(200)))
    assert (tmp_path / "annotations.json").read_bytes() == before
    assert annotations.load(str(tmp_path), "owner") == original
    assert not list(tmp_path.rglob("*.tmp"))
    # Failed image publication cannot leave a partial content-addressed asset.
    if failed_asset:
        assert len(list((tmp_path / "annotations").glob("*.png"))) == 1


def test_rename_collision_and_empty_save_preserve_other_groups(tmp_path: Path) -> None:
    items = marks(image_url())
    annotations.save(str(tmp_path), "old", items)
    annotations.save(str(tmp_path), "other", items)
    with pytest.raises(ValueError, match="已存在"):
        annotations.save(str(tmp_path), "other", items, old_label="old", include_images=False)
    annotations.save(str(tmp_path), "new", items, old_label="old", include_images=False)
    assert set(annotations.read_document(str(tmp_path))["groups"]) == {"new", "other"}
    assert annotations.save(str(tmp_path), "new", [], include_images=False) == {
        "label": "new",
        "annotations": [],
        "count": 0,
    }
    assert set(annotations.read_document(str(tmp_path))["groups"]) == {"other"}
    with patch.object(annotations, "_write_document", side_effect=AssertionError("already absent")):
        annotations.save(str(tmp_path), "new", [], include_images=False)
