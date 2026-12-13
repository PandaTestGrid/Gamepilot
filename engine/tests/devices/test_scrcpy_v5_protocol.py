"""v5 session metadata records are not length-prefixed video packets."""

import struct
import sys
from types import SimpleNamespace
from unittest.mock import Mock

import pytest

from gamepilot.devices.scrcpy import PACKET_FLAG_CONFIG, PACKET_FLAG_KEY_FRAME, ScrcpyChannel


def test_session_record_then_config_and_frame(monkeypatch):
    channel = ScrcpyChannel("s", "adb", "server")
    channel._video = Mock()
    channel._codec = Mock()
    decoder = Mock()
    decoder.parse.return_value = []
    factory = Mock(return_value=decoder)
    monkeypatch.setitem(sys.modules, "av", SimpleNamespace(CodecContext=SimpleNamespace(create=factory)))
    config = b"config"
    frame = b"frame"
    reads = Mock(
        side_effect=[
            struct.pack(">III", 0x80000001, 1920, 1080),
            struct.pack(">QI", PACKET_FLAG_CONFIG, len(config)),
            config,
            struct.pack(">QI", PACKET_FLAG_KEY_FRAME | 12345, len(frame)),
            frame,
            None,
        ]
    )
    channel._read_maybe = reads
    channel._decode_loop()
    assert channel.video_size == (1920, 1080)
    assert [call.args[0] for call in reads.call_args_list] == [12, 12, 6, 12, 5, 12]
    assert [call.args[0] for call in decoder.parse.call_args_list] == [config, frame]
    factory.assert_called_once_with("h264", "r")


@pytest.mark.parametrize("flags,width,height", [(0, 100, 200), (0x80000000, 0, 100), (0x80000000, 100, 65536)])
def test_reject_invalid_session_metadata(flags, width, height):
    channel = ScrcpyChannel("s", "adb", "server")
    with pytest.raises(RuntimeError):
        channel._session_meta(struct.pack(">III", flags, width, height))
