"""Trusted local tool extensions with explicitly scoped runtime permissions."""

from .manager import Extensions

EXTENSIONS = Extensions()

__all__ = ["EXTENSIONS", "Extensions"]
