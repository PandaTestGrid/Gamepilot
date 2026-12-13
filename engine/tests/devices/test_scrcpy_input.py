"""Byte-level scrcpy 3.3.4 key, scroll and existing multi-touch contracts."""

from __future__ import annotations

import struct
from unittest.mock import Mock

import pytest

from gamepilot.devices.scrcpy import ScrcpyChannel


@pytest.fixture
def channel() -> ScrcpyChannel:
    result = ScrcpyChannel("test", "adb", "server")
    result.video_size = (101, 201)
    result._control = Mock()
    return result


def packets(channel: ScrcpyChannel) -> list[bytes]:
    return [call.args[0] for call in channel._control.sendall.call_args_list]


def test_key_event_bytes_repeat_and_metastate(channel: ScrcpyChannel) -> None:
    channel.key_event("down", 29, repeat=7, metastate=0x102031)
    channel.key_event("up", 29)
    assert packets(channel) == [
        bytes.fromhex("00 00 0000001d 00000007 00102031"),
        bytes.fromhex("00 01 0000001d 00000000 00000000"),
    ]
    assert all(len(packet) == 14 for packet in packets(channel))


@pytest.mark.parametrize("action", ["", "press", "DOWN", 0, None, []])
def test_key_event_rejects_invalid_action(channel: ScrcpyChannel, action: object) -> None:
    with pytest.raises(ValueError, match="action"):
        channel.key_event(action, 29)
    assert packets(channel) == []


@pytest.mark.parametrize("field", ["keycode", "repeat", "metastate"])
@pytest.mark.parametrize("value", [-1, 2**32, True, 1.5, "29", None])
def test_key_event_rejects_non_uint32(channel: ScrcpyChannel, field: str, value: object) -> None:
    args = {"keycode": 29, "repeat": 0, "metastate": 0, field: value}
    with pytest.raises(ValueError, match=field):
        channel.key_event("down", **args)
    assert packets(channel) == []


def test_key_event_accepts_uint32_boundaries(channel: ScrcpyChannel) -> None:
    channel.key_event("down", 0xFFFFFFFF, 0xFFFFFFFF, 0xFFFFFFFF)
    assert packets(channel) == [b"\x00\x00" + b"\xff" * 12]


def test_scroll_334_exact_21_byte_packet(channel: ScrcpyChannel) -> None:
    # Official v3.3.4 control_msg.c: type=3, position=12B,
    # hscroll/vscroll = signed fixed-point(clamp(axis/16)), buttons=u32.
    channel.scroll(0.5, 0.25, 1, -2, buttons=0x10203040)
    assert packets(channel) == [bytes.fromhex("03 00000032 00000032 0065 00c9 0800 f000 10203040")]
    assert len(packets(channel)[0]) == 21


@pytest.mark.parametrize(
    ("horizontal", "vertical", "expected"),
    [
        (16, -16, (32767, -32768)),
        (99, -99, (32767, -32768)),
        (0.125, -0.125, (256, -256)),
        (0.0009, -0.0009, (1, -1)),
        (0, 0, (0, 0)),
    ],
)
def test_scroll_fixedpoint_clamps_and_truncates(
    channel: ScrcpyChannel, horizontal: float, vertical: float, expected: tuple[int, int]
) -> None:
    channel.scroll(-1, 2, horizontal, vertical)
    packet = packets(channel)[0]
    assert struct.unpack(">BIIHHhhI", packet) == (3, 0, 200, 101, 201, *expected, 0)


@pytest.mark.parametrize("field", ["x", "y", "hscroll", "vscroll"])
@pytest.mark.parametrize("value", [float("nan"), float("inf"), float("-inf"), True, "1", None])
def test_scroll_rejects_invalid_numbers(channel: ScrcpyChannel, field: str, value: object) -> None:
    args = {"x": 0.5, "y": 0.5, "hscroll": 1.0, "vscroll": 1.0, field: value}
    with pytest.raises(ValueError):
        channel.scroll(**args)
    assert packets(channel) == []


@pytest.mark.parametrize("value", [-1, 2**32, True, 1.5])
def test_scroll_rejects_invalid_buttons(channel: ScrcpyChannel, value: object) -> None:
    with pytest.raises(ValueError, match="buttons"):
        channel.scroll(0.5, 0.5, 0, 1, buttons=value)
    assert packets(channel) == []


@pytest.mark.parametrize("size", [(0, 0), (0, 100), (65536, 100)])
def test_scroll_requires_video_dimensions(channel: ScrcpyChannel, size: tuple[int, int]) -> None:
    channel.video_size = size
    with pytest.raises(RuntimeError, match="视频尺寸"):
        channel.scroll(0.5, 0.5, 0, 1)
    assert packets(channel) == []


@pytest.mark.parametrize(
    "method,args",
    [("key_event", ("down", 29)), ("scroll", (0.5, 0.5, 0, 1)), ("realtime_text", ("中文😀",))],
)
def test_new_inputs_honor_closed_control(channel: ScrcpyChannel, method: str, args: tuple) -> None:
    channel._control_closed = True
    with pytest.raises(RuntimeError, match="控制通道未就绪"):
        getattr(channel, method)(*args)
    assert packets(channel) == []


def test_failed_send_poisoned_channel_cannot_send_more_input(channel: ScrcpyChannel) -> None:
    channel.touch_down(0.2, 0.3, pointer_id=1, owner="held")
    channel._control.sendall.side_effect = BrokenPipeError("broken")
    with pytest.raises(BrokenPipeError):
        channel.key_event("down", 29)
    assert channel.max_touch_points == 0
    assert channel._active_touches == {}
    channel._control.sendall.reset_mock()
    channel._control.sendall.side_effect = None
    with pytest.raises(ConnectionError, match="断开"):
        channel.scroll(0.5, 0.5, 0, 1)
    assert packets(channel) == []


@pytest.mark.parametrize("value", ["中文😀", " \n中文 👩🏽‍💻\n ", "  ASCII  text \n", " ", "\n", "a\x00b"])
def test_realtime_text_334_clipboard_preserves_unicode_and_whitespace(channel: ScrcpyChannel, value: str) -> None:
    channel.text = Mock(side_effect=AssertionError("INJECT_TEXT must not be used"))
    channel._adb = Mock(side_effect=AssertionError("ADB fallback must not be used"))
    channel.realtime_text(value)
    raw = value.encode("utf-8")
    sent = packets(channel)
    # Official v3.3.4 control_msg.c: type=9, sequence=u64 at 1, paste=u8 at 9,
    # UTF-8 byte length=u32 at 10, text at 14. sequence=0 requests no ACK.
    assert sent == [b"\x09" + b"\x00" * 8 + b"\x01" + len(raw).to_bytes(4, "big") + raw]
    assert struct.unpack(">BQBI", sent[0][:14]) == (9, 0, 1, len(raw))
    assert sent[0][14:].decode("utf-8") == value
    assert all(packet[0] != 1 for packet in sent)
    channel.text.assert_not_called()
    channel._adb.assert_not_called()


def test_realtime_text_empty_is_noop_even_without_control(channel: ScrcpyChannel) -> None:
    channel._control = None
    channel.realtime_text("")


@pytest.mark.parametrize("value", [None, 123, True, b"text", []])
def test_realtime_text_rejects_non_string(channel: ScrcpyChannel, value: object) -> None:
    with pytest.raises(ValueError, match="字符串"):
        channel.realtime_text(value)
    assert packets(channel) == []


def test_realtime_text_rejects_invalid_unicode_without_partial_send(channel: ScrcpyChannel) -> None:
    with pytest.raises(UnicodeEncodeError):
        channel.realtime_text("prefix\ud800suffix")
    assert packets(channel) == []


@pytest.mark.parametrize("value", ["x" * 262130, "中" * 87376 + "ab"], ids=["ascii-max", "utf8-max"])
def test_realtime_text_accepts_exact_maximum_utf8_length(channel: ScrcpyChannel, value: str) -> None:
    channel.realtime_text(value)
    packet = packets(channel)[0]
    assert len(packet) == 1 << 18
    assert struct.unpack(">BQBI", packet[:14]) == (9, 0, 1, 262130)
    assert packet[14:].decode("utf-8") == value


@pytest.mark.parametrize(
    "value", ["x" * 262131, "中" * 87377, "😀" * 65533], ids=["ascii-over", "chinese-over", "emoji-over"]
)
def test_realtime_text_rejects_oversize_instead_of_truncating(channel: ScrcpyChannel, value: str) -> None:
    with pytest.raises(ValueError, match="262130"):
        channel.realtime_text(value)
    assert packets(channel) == []


def test_realtime_text_honors_poisoned_channel(channel: ScrcpyChannel) -> None:
    channel._control.sendall.side_effect = BrokenPipeError("broken")
    with pytest.raises(BrokenPipeError):
        channel.realtime_text("中文😀")
    channel._control.sendall.reset_mock()
    channel._control.sendall.side_effect = None
    with pytest.raises(ConnectionError, match="断开"):
        channel.realtime_text("must not retry or fallback")
    assert packets(channel) == []


def test_legacy_key_text_packets_remain_compatible(channel: ScrcpyChannel) -> None:
    channel.key(4)
    channel.text(" \n中 ")
    raw = " \n中 ".encode()
    assert packets(channel) == [
        struct.pack(">BBIII", 0, 0, 4, 0, 0),
        struct.pack(">BBIII", 0, 1, 4, 0, 0),
        struct.pack(">BI", 1, len(raw)) + raw,
    ]


def test_scroll_keyboard_do_not_change_multitouch_identity_or_owner(channel: ScrcpyChannel) -> None:
    channel.touch_down(0.1, 0.2, pointer_id=1, owner="a")
    channel.touch_down(0.3, 0.4, pointer_id=2, owner="b")
    channel.scroll(0.5, 0.5, 0, 1)
    channel.key_event("down", 29)
    channel.key_event("up", 29)
    channel.text("x")
    with pytest.raises(ValueError, match="owner"):
        channel.touch_move(0.9, 0.9, pointer_id=1, owner="b")
    channel.release_touches(owner="a")
    assert channel._active_touches == {2: ("b", 0.3, 0.4)}
    touch_packets = [struct.unpack(">BBQIIHHHII", p) for p in packets(channel) if p[0] == 2]
    assert [(p[1], p[2]) for p in touch_packets] == [(0, 17), (0, 18), (1, 17)]
    for pointer in range(3, 11):
        channel.touch_down(0.5, 0.5, pointer_id=pointer, owner="b")
    channel.touch_down(0.5, 0.5, pointer_id=1, owner="b")
    with pytest.raises(ValueError, match="10"):
        channel.touch("down", 0.5, 0.5)
    channel.release_touches(owner="b")
    assert channel._active_touches == {}
