"""Optional trusted local model components, isolated from the main engine."""

from .manager import ModelComponents

MODEL_COMPONENTS = ModelComponents()

__all__ = ["MODEL_COMPONENTS", "ModelComponents"]
