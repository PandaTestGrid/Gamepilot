"""A failed binary stream must re-enable JPEG notification fallback."""
from unittest.mock import Mock

from gamepilot.frames import FrameSink


def test_send_failure_clears_connected_and_closes_socket(monkeypatch):
    sink = FrameSink("tcp:127.0.0.1:1")
    socket = Mock()
    socket.sendall.side_effect = TimeoutError("host stalled")
    sink._socket = socket

    def connect():
        sink._ready.set()
        return True

    monkeypatch.setattr(sink, "_connect", connect)
    sink.submit("device", b"jpeg")
    sink._run()
    assert not sink.connected
    assert sink.sent == 0
    socket.close.assert_called_once()


def test_close_clears_connected():
    sink = FrameSink("tcp:127.0.0.1:1")
    sink._ready.set()
    sink.close()
    assert not sink.connected
