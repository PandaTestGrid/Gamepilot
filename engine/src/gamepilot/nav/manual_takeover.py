"""Stop conflicting navigation before committing an unreserved manual input intent."""
from __future__ import annotations

from .input_reservation import check, is_reserved, navigation_conflicts


def takeover(device_id: str, owner: str) -> None:
    """Release via runtime stop, never by force-clearing reservation ownership.

    Called before acquiring session/input locks. Runtime stop can join workers
    which need those locks to send their final UP. The reservation snapshot has
    no registry locks held while stopping, including follow's completion prune.
    """
    runs = navigation_conflicts(device_id, owner)
    errors: list[str] = []
    for reserved_owner, run in runs:
        try:
            status = run.stop()
            if run.active or status.get("active", True) or is_reserved(device_id, reserved_owner):
                raise RuntimeError(status.get("error") or "导航未能安全停止或输入尚未释放")
        except Exception as error:
            errors.append(str(error))
    if errors:
        raise RuntimeError(f"手动输入已拒绝：{'；'.join(errors)}")
    # Unknown owners and a newly arrived reservation must still fail closed.
    check(device_id, owner)
