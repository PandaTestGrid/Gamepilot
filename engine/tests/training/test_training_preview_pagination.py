"""Preview pagination covers the selected dataset without rendering off-page images."""

from __future__ import annotations

from typing import Any

import pytest

from gamepilot.core.training import training_dataset as dataset
from gamepilot.core.training import training_snapshot, training_snapshot_images, training_snapshot_preview
from gamepilot.rpc import training


def scan() -> dataset._Scan:
    value = dataset._Scan(root="/workspace")
    for label, count in (("alpha", 15), ("beta", 8), ("gamma", 2)):
        for index in range(count):
            value.examples.append(dataset._Example(
                label=label, workflow="first", workflow_path="first",
                template=f"/workspace/{label}-{index:02}.png", rect=(0.1, 0.1, 0.2, 0.2),
                image_hash=f"{label}-{index}",
            ))
    value.workflows.append(dataset._Workflow("first", "first", examples=25))
    return value


def thumbnail(path: str) -> dataset._SampleImage:
    return dataset._SampleImage(path, 32, 24)


def test_pages_preserve_global_class_rotation_and_full_scope_statistics() -> None:
    full = dataset._preview_scan(scan(), sample_limit=100, thumbnail_for=thumbnail)
    assert full["sampleTotal"] == full["totalImages"] == 25
    assert [item["label"] for item in full["samples"][:9]] == [
        "alpha", "beta", "gamma", "alpha", "beta", "gamma", "alpha", "beta", "alpha",
    ]
    default = dataset._preview_scan(scan(), thumbnail_for=thumbnail)
    assert default["sampleOffset"] == 0 and default["sampleLimit"] == 12
    assert default["samples"] == full["samples"][:12]
    pages = []
    for offset in range(0, 28, 7):
        calls = []

        def render(path: str, calls: list[str] = calls) -> dataset._SampleImage:
            calls.append(path)
            return thumbnail(path)

        page = dataset._preview_scan(scan(), sample_offset=offset, sample_limit=7, thumbnail_for=render)
        assert page["sampleOffset"] == offset and page["sampleLimit"] == 7
        assert page["samples"] == full["samples"][offset:offset + 7]
        assert len(calls) == len(page["samples"])
        for key in ("classes", "sources", "warnings", "blockers", "ready", "totalImages", "totalBoxes", "sampleTotal"):
            assert page[key] == full[key]
        pages.extend(page["samples"])
    assert pages == full["samples"]
    assert len({sample["source"] for sample in pages}) == 25


def test_multilabel_frames_are_not_repeated_across_pages() -> None:
    value = scan()
    first = value.examples[0]
    value.examples.append(dataset._Example(
        label="beta", workflow=first.workflow, workflow_path=first.workflow_path,
        template=first.template, rect=(0.5, 0.5, 0.2, 0.2), image_hash=first.image_hash,
    ))
    full = dataset._preview_scan(value, sample_limit=100, thumbnail_for=thumbnail)
    assert full["sampleTotal"] == 25
    assert len({item["source"] for item in full["samples"]}) == 25
    shared = next(item for item in full["samples"] if item["source"] == "alpha-00.png")
    assert shared["boxes"] == 2
    assert shared["boxList"] == [
        {"label": "alpha", "rect": [0.1, 0.1, 0.2, 0.2]},
        {"label": "beta", "rect": [0.5, 0.5, 0.2, 0.2]},
    ]


def test_pagination_applies_after_filtering_and_deduplication() -> None:
    value = scan()
    value.examples.append(value.examples[0])
    value.examples.append(dataset._Example(
        label="alpha", workflow="second", workflow_path="second", template="/workspace/excluded.png",
        rect=(0.1, 0.1, 0.2, 0.2), image_hash="excluded",
    ))
    value.workflows.append(dataset._Workflow("second", "second", examples=1))
    result = dataset._preview_scan(
        value, classes=["alpha"], sources=["first"], sample_offset=12, sample_limit=7, thumbnail_for=thumbnail,
    )
    assert result["sampleTotal"] == result["totalImages"] == 15
    assert result["totalBoxes"] == 16
    assert len(result["samples"]) == 3
    assert [item["source"] for item in result["samples"]] == [f"alpha-{index:02}.png" for index in range(12, 15)]


@pytest.mark.parametrize("selection", [{}, {"classes": []}, {"sources": []}])
def test_out_of_range_page_never_renders(selection: dict[str, Any]) -> None:
    result = dataset._preview_scan(
        scan(), **selection, sample_offset=10**30,
        thumbnail_for=lambda _: pytest.fail("off-page image rendered"),
    )
    assert result["samples"] == []
    assert result["sampleOffset"] == 10**30
    assert result["sampleTotal"] == (25 if not selection else 0)


def test_snapshot_pagination_only_requests_page_thumbnails(monkeypatch: pytest.MonkeyPatch) -> None:
    snapshot = training_snapshot.AnnotationSnapshot(
        images=tuple("unused" for _ in range(25)),
        annotations=tuple(training_snapshot.SnapshotAnnotation(
            image_id=index, label="alpha", rect=(0.1, 0.1, 0.2, 0.2), width=32, height=24,
        ) for index in range(25)),
    )
    calls = []

    def inspect(image: str) -> dataset._SampleImage:
        calls.append(image)
        return thumbnail(image)

    monkeypatch.setattr(training_snapshot_images, "inspect", inspect)
    result = training_snapshot_preview.preview(snapshot, sample_offset=12, sample_limit=5)
    assert len(calls) == len(result["samples"]) == 5
    assert result["sampleTotal"] == result["totalImages"] == result["totalBoxes"] == 25
    assert len({item["source"] for item in result["samples"]}) == 5
    assert result["annotationFrameIdentity"] is True


class Server:
    def __init__(self) -> None:
        self.methods: dict[str, Any] = {}

    def method(self, name: str) -> Any:
        def register(fn: Any) -> Any:
            self.methods[name] = fn
            return fn
        return register


def handler(monkeypatch: pytest.MonkeyPatch) -> Any:
    server = Server()
    training.register(server, object())
    monkeypatch.setattr(training, "_dataset_root", lambda _: "workspace")
    return server.methods["model.dataset.preview"]


@pytest.mark.parametrize("key,value", [
    ("sampleOffset", -1), ("sampleOffset", True), ("sampleOffset", 1.5), ("sampleOffset", "1"),
    ("sampleOffset", None), ("sampleLimit", 0), ("sampleLimit", 101), ("sampleLimit", False),
    ("sampleLimit", 1.5), ("sampleLimit", "12"), ("sampleLimit", None),
])
@pytest.mark.parametrize("snapshot", [False, True])
def test_rpc_rejects_invalid_pagination_before_loading(
    monkeypatch: pytest.MonkeyPatch, key: str, value: Any, snapshot: bool,
) -> None:
    params = {key: value}
    if snapshot:
        params["annotationSnapshot"] = {}
    with pytest.raises(ValueError, match=key):
        handler(monkeypatch)(params)


@pytest.mark.parametrize("snapshot", [False, True])
@pytest.mark.parametrize("params,expected", [({}, (0, 12)), ({"sampleOffset": 12, "sampleLimit": 100}, (12, 100))])
def test_rpc_forwards_pagination_to_both_preview_paths(
    monkeypatch: pytest.MonkeyPatch, snapshot: bool, params: dict[str, Any], expected: tuple[int, int],
) -> None:
    def preview(*args: Any, **kwargs: Any) -> dict[str, Any]:
        assert (kwargs["sample_offset"], kwargs["sample_limit"]) == expected
        return {"ok": True}

    monkeypatch.setattr(dataset, "preview", preview)
    monkeypatch.setattr(training_snapshot_preview, "preview", preview)
    monkeypatch.setattr(training_snapshot, "parse", lambda _: object())
    request = dict(params)
    if snapshot:
        request["annotationSnapshot"] = {}
    assert handler(monkeypatch)(request) == {"ok": True}
