"""Frame availability is independent of the device connection."""


class CapturePausedError(RuntimeError):
    """The target still exists, but is temporarily not producing usable frames."""
