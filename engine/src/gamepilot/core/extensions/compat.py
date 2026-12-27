"""Plugin host compatibility checks for manifest `engines.gamepilot`."""

from __future__ import annotations

import re
from dataclasses import dataclass

from ... import __version__ as _version

HOST_VERSION = _version

_VERSION = re.compile(r"^v?(\d+)\.(\d+)\.(\d+)$")
_COMPARATOR = re.compile(r"(>=|<=|>|<|=|\^|~)?\s*(v?\d+\.\d+\.\d+|\*)")
_MAX_VERSION_LENGTH = 64
_MAX_REQUIREMENT_LENGTH = 256


@dataclass(frozen=True, order=True)
class Version:
    major: int
    minor: int
    patch: int


@dataclass(frozen=True)
class Comparator:
    operator: str
    version: Version


def parse_version(text: str) -> Version:
    """Parse a release-only semantic version (for example 0.1.2)."""
    if not isinstance(text, str) or len(text) > _MAX_VERSION_LENGTH:
        raise ValueError("Invalid version")
    match = _VERSION.fullmatch(text.strip())
    if match is None:
        raise ValueError("Invalid version")
    major, minor, patch = (int(part) for part in match.groups())
    if any(part > 1_000_000 for part in (major, minor, patch)):
        raise ValueError("Invalid version")
    return Version(major, minor, patch)


def _bump_major(version: Version) -> Version:
    return Version(version.major + 1, 0, 0)


def _bump_minor(version: Version) -> Version:
    return Version(version.major, version.minor + 1, 0)


def _expand(operator: str, version: Version) -> list[Comparator]:
    if operator == "" or operator == "=":
        return [Comparator("=", version)]
    if operator == "^":
        # ^0.1.2 -> <0.2.0, ^1.2.3 -> <2.0.0, ^0.0.3 -> <0.0.4
        if version.major > 0:
            upper = _bump_major(version)
        elif version.minor > 0:
            upper = _bump_minor(version)
        else:
            upper = Version(version.major, version.minor, version.patch + 1)
        return [Comparator(">=", version), Comparator("<", upper)]
    if operator == "~":
        # ~0.1.2 -> <0.2.0, ~0.0.2 -> <0.1.0, ~1.2.3 -> <1.3.0
        return [Comparator(">=", version), Comparator("<", _bump_minor(version))]
    return [Comparator(operator, version)]


def _parse_alternative(text: str) -> tuple[Comparator, ...]:
    compact = text.replace(",", " ").strip()
    if not compact:
        raise ValueError("Invalid requirement")
    if compact == "*":
        return ()
    position = 0
    comparators: list[Comparator] = []
    while position < len(compact):
        while position < len(compact) and compact[position].isspace():
            position += 1
        if position >= len(compact):
            break
        match = _COMPARATOR.match(compact, position)
        if match is None:
            raise ValueError("Invalid requirement")
        operator = match.group(1) or ""
        target = match.group(2)
        if target == "*":
            if operator:
                raise ValueError("Invalid requirement")
        else:
            comparators.extend(_expand(operator, parse_version(target)))
        position = match.end()
        if position < len(compact) and not compact[position].isspace() and compact[position] != ",":
            raise ValueError("Invalid requirement")
    if not comparators and compact != "*":
        raise ValueError("Invalid requirement")
    return tuple(comparators)


def parse_requirement(text: str) -> tuple[tuple[Comparator, ...], ...]:
    """Parse '||' alternatives of simple semver comparators."""
    if not isinstance(text, str) or not text.strip() or len(text) > _MAX_REQUIREMENT_LENGTH:
        raise ValueError("Invalid requirement")
    return tuple(_parse_alternative(part) for part in text.split("||"))


def validate_requirement(text: str) -> None:
    parse_requirement(text)


def _matches(version: Version, comparator: Comparator) -> bool:
    if comparator.operator == "=":
        return version == comparator.version
    if comparator.operator == ">=":
        return version >= comparator.version
    if comparator.operator == "<=":
        return version <= comparator.version
    if comparator.operator == ">":
        return version > comparator.version
    return version < comparator.version


def is_compatible(requirement: str, host_version: str = HOST_VERSION) -> bool:
    alternatives = parse_requirement(requirement)
    host = parse_version(host_version)
    return any(all(_matches(host, comparator) for comparator in alternative) for alternative in alternatives)


def check_engines(manifest: dict, host_version: str = HOST_VERSION) -> None:
    """Raise when a v2 manifest declares an incompatible GamePilot engine range."""
    engines = manifest.get("engines")
    if engines is None:
        return
    requirement = engines.get("gamepilot")
    if not isinstance(requirement, str):
        raise ValueError("Invalid extension engines")
    validate_requirement(requirement)
    if not is_compatible(requirement, host_version):
        raise ValueError(
            f"插件需要 GamePilot {requirement}，当前版本 {host_version}"
        )
