"""Copy-on-write publication must preserve concurrent edits and session ownership."""

from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from threading import Event, Lock

import pytest

from gamepilot.rpc import dataset_media
from gamepilot.rpc.dataset_media import DatasetMediaSession

RID = "a" * 32


def mounted(tmp_path: Path) -> DatasetMediaSession:
    source = tmp_path / "bundle.sqlite3"
    source.write_bytes(b"immutable recording")
    media = DatasetMediaSession()
    media.attach_readonly_recording(RID, source)
    return media


def test_concurrent_materialization_copies_only_once(tmp_path, monkeypatch):
    media = mounted(tmp_path)
    copying, release, second_started = Event(), Event(), Event()
    count_lock = Lock()
    copies = 0
    original = dataset_media.shutil.copyfile

    def copy(source, destination):
        nonlocal copies
        with count_lock:
            copies += 1
        copying.set()
        assert release.wait(5)
        return original(source, destination)

    def second():
        second_started.set()
        media.ensure_writable_recording(RID)

    monkeypatch.setattr(dataset_media.shutil, "copyfile", copy)
    try:
        with ThreadPoolExecutor(max_workers=2) as pool:
            first = pool.submit(media.ensure_writable_recording, RID)
            assert copying.wait(5)
            other = pool.submit(second)
            assert second_started.wait(5)
            release.set()
            first.result(timeout=5)
            other.result(timeout=5)
        assert copies == 1
        assert Path(media._recording_path(RID)).read_bytes() == b"immutable recording"
    finally:
        release.set()
        media.close()


def test_failed_copy_keeps_mount_and_can_retry(tmp_path, monkeypatch):
    media = mounted(tmp_path)
    source = media._recording_path(RID)
    original = dataset_media.shutil.copyfile

    def fail(source, destination):
        Path(destination).write_bytes(b"partial")
        raise OSError("copy failed")

    try:
        monkeypatch.setattr(dataset_media.shutil, "copyfile", fail)
        with pytest.raises(OSError, match="copy failed"):
            media.ensure_writable_recording(RID)
        assert media._recording_path(RID) == source
        assert not list(Path(media._recordings_dir).glob("*.tmp"))
        monkeypatch.setattr(dataset_media.shutil, "copyfile", original)
        media.ensure_writable_recording(RID)
        assert media._recording_path(RID) != source
    finally:
        media.close()


@pytest.mark.parametrize("action", ["close", "delete"])
def test_copy_cannot_publish_after_session_close_or_take_delete(tmp_path, monkeypatch, action):
    media = mounted(tmp_path)
    source = Path(media._recording_path(RID))
    original = dataset_media.shutil.copyfile

    def copy(source, destination):
        original(source, destination)
        if action == "close":
            media.close()
        else:
            media.delete_recording(RID)

    monkeypatch.setattr(dataset_media.shutil, "copyfile", copy)
    try:
        with pytest.raises((RuntimeError, ValueError), match=r"关闭|找不到"):
            media.ensure_writable_recording(RID)
        assert source.read_bytes() == b"immutable recording"
        if media._recordings_dir:
            assert not (Path(media._recordings_dir) / f"{RID}.sqlite3").exists()
            assert not list(Path(media._recordings_dir).glob("*.tmp"))
    finally:
        media.close()
