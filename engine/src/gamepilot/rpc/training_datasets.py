"""Named training dataset RPC; sessions are only needed for recording resources."""

from __future__ import annotations

from typing import TYPE_CHECKING, Any

from ..core.training import training_dataset_recordings, training_datasets
from .params import optional_str, require_str

if TYPE_CHECKING:
    from .session import SessionManager
    from .stdio import RpcServer

#: 数据集加载进度通知（`requestId` 可选：旧调用不传就没有通知）
LOAD_PROGRESS_METHOD = "training.dataset.load.progress"


def _collect_bundles(manager: SessionManager, dataset_id: str) -> None:
    """Best-effort GC of old recording bundles after a successful load/save.

    Safe by design: the current manifest bundle and every bundle mounted by a live
    media session are kept, and freshly written bundles get a grace period.
    """
    try:
        directory, keep = training_datasets.current_recording_bundle(dataset_id)
    except (OSError, ValueError):
        return
    training_dataset_recordings.collect_unreferenced_bundles(
        directory,
        keep=keep,
        media_sessions=list(manager.media_sessions.values()),
    )


def register(server: RpcServer, manager: SessionManager) -> None:
    @server.method("training.dataset.list")
    def _list(params: dict[str, Any]) -> dict[str, Any]:
        return training_datasets.list_datasets()

    @server.method("training.dataset.create")
    def _create(params: dict[str, Any]) -> dict[str, Any]:
        return training_datasets.create(require_str(params, "name"))

    @server.method("training.dataset.load")
    def _load(params: dict[str, Any]) -> dict[str, Any]:
        dataset_id = require_str(params, "id")
        request_id = optional_str(params, "requestId")

        def progress(phase: str, completed: int | None, total: int | None) -> None:
            # 只报真实进度（metadata/assets/recordings/complete）；没有 requestId 的旧
            # 调用不下发通知，行为与以前一致。
            if not request_id:
                return
            server.notify(
                LOAD_PROGRESS_METHOD,
                {
                    "requestId": request_id,
                    "datasetId": dataset_id,
                    "phase": phase,
                    "completed": completed,
                    "total": total,
                },
            )

        session = manager.create_media_session()
        try:
            result = training_datasets.load(
                dataset_id,
                session=session,
                progress=progress if request_id else None,
            )
        except BaseException:
            manager.close_media_session(session.media_session_id)
            raise
        _collect_bundles(manager, dataset_id)
        return {**result, "deviceId": session.media_session_id, "mediaSessionId": session.media_session_id}

    @server.method("training.dataset.release")
    def _release(params: dict[str, Any]) -> dict[str, Any]:
        manager.close_media_session(require_str(params, "mediaSessionId"))
        return {"ok": True}

    @server.method("training.dataset.save")
    def _save(params: dict[str, Any]) -> dict[str, Any]:
        dataset_id = require_str(params, "id")
        session = None
        if "deviceId" in params:
            device_id = require_str(params, "deviceId")
            session = manager.resolve_recording_session(device_id)
            if "recordings" in params:
                for item in training_dataset_recordings.parse(params["recordings"]):
                    owner = manager.resolve_recording_session(device_id, item["recordingId"])
                    if owner._recording_id == item["recordingId"]:
                        raise RuntimeError("录制中不能保存数据集，请先停止录屏")
        result = training_datasets.save(
            dataset_id,
            params.get("annotationSnapshot"),
            image_sources=params.get("imageSources"),
            recordings=params.get("recordings", training_dataset_recordings.MISSING),
            session=session,
            samples=params.get("samples"),
        )
        _collect_bundles(manager, dataset_id)
        return result
