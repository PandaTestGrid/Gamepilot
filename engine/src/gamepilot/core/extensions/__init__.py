"""Trusted local extension platform: packages, lifecycle and independent runtimes."""

from .manager import Extensions

EXTENSIONS = Extensions()

__all__ = ["EXTENSIONS", "Extensions"]
