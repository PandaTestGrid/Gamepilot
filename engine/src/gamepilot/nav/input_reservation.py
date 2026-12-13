"""Device input reservations: navigation is exclusive; camera may share mapped movement."""
import threading
from typing import Any

_LOCK = threading.Lock()
_OWNERS: dict[str, str] = {}  # Primary owner retained for existing diagnostics.
_RESERVATIONS: dict[str, dict[str, str]] = {}
_NAVIGATION: dict[str, dict[str, Any]] = {}


class CameraReservationBusyError(ValueError):
    """An exclusive claim conflicts only with another owner's camera reservation."""


def _compatible(left: str, right: str) -> bool:
    return {left, right} == {"camera", "mapped"}


def claim(device_id: str, owner: str, *, role: str = "exclusive", navigation: Any = None) -> None:
    with _LOCK:
        owners = _RESERVATIONS.setdefault(device_id, {})
        conflicts = {held for other, held in owners.items() if other != owner and not _compatible(role, held)}
        if conflicts:
            if role == "exclusive" and conflicts == {"camera"}:
                raise CameraReservationBusyError('该设备已有导航执行或视角 owner，请先停止当前模式')
            raise ValueError('该设备已有导航执行或视角 owner，请先停止当前模式')
        owners[owner] = role
        _OWNERS.setdefault(device_id, owner)
        if navigation is not None:
            _NAVIGATION.setdefault(device_id, {})[owner] = navigation


def navigation_conflicts(device_id: str, owner: str) -> list[tuple[str, Any]]:
    """Snapshot conflicting runs; never call runtime methods under the reservation lock.

    Reserved callers (navigation itself and mapped input) retain their existing
    ownership semantics. Only an unreserved manual runtime may request takeover.
    """
    with _LOCK:
        owners = _RESERVATIONS.get(device_id, {})
        if not owner.startswith("manual:") or owner in owners:
            return []
        navigation = _NAVIGATION.get(device_id, {})
        # Every owner needs an authenticated stop handle (including mapped
        # holds). Unknown ownership must not partially stop a sharing runtime.
        if any(other not in navigation for other in owners):
            return []
        return [(other, run) for other, run in navigation.items()
                if other in owners and not _compatible("exclusive", owners[other])]


def is_reserved(device_id: str, owner: str) -> bool:
    with _LOCK:
        return owner in _RESERVATIONS.get(device_id, {})


def allowed_owners(device_id: str, owner: str | None, *, role: str = "exclusive") -> set[str]:
    """Snapshot before the session input lock; never acquire mapping locks here."""
    with _LOCK:
        return {other for other, held in _RESERVATIONS.get(device_id, {}).items()
                if other == owner or _compatible(role, held)}


def check(device_id: str, owner: str) -> None:
    """Only explicitly reserved mapped input may coexist with camera ownership."""
    with _LOCK:
        owners = _RESERVATIONS.get(device_id, {})
        role = owners.get(owner, "exclusive")
        if any(other != owner and not _compatible(role, held) for other, held in owners.items()):
            raise ValueError('该设备已有输入执行 owner，请先停止当前模式')


def release(device_id: str, owner: str) -> None:
    with _LOCK:
        owners = _RESERVATIONS.get(device_id, {})
        owners.pop(owner, None)
        navigation = _NAVIGATION.get(device_id, {})
        navigation.pop(owner, None)
        if not navigation:
            _NAVIGATION.pop(device_id, None)
        if not owners:
            _RESERVATIONS.pop(device_id, None)
            _OWNERS.pop(device_id, None)
        elif _OWNERS.get(device_id) == owner:
            _OWNERS[device_id] = next(iter(owners))
