"""Android 无线调试：只测命令解析与失败分支，不起真 adb。"""

from __future__ import annotations

import pytest

from gamepilot.devices import wireless


def fake_run(outputs: dict[tuple[str, ...], tuple[int, str]], calls: list[tuple[str, ...]]):
    def run(args: list[str], timeout: float = 15.0) -> tuple[int, str]:
        key = tuple(args)
        calls.append(key)
        for pattern, response in outputs.items():
            if key[-len(pattern) :] == pattern:
                return response
        return 0, ""

    return run


def test_scan_parses_pairing_and_connect_services(monkeypatch: pytest.MonkeyPatch) -> None:
    payload = (
        "List of discovered mdns services\n"
        "adb-73UG-abc\t_adb-tls-connect._tcp\t192.168.1.5:37099\n"
        "adb-73UG-pair\t_adb-tls-pairing._tcp\t192.168.1.5:37123\n"
    )
    calls: list[tuple[str, ...]] = []
    monkeypatch.setattr(wireless, "_adb", lambda *args: ["adb", *args])
    monkeypatch.setattr(wireless, "_run", fake_run({("mdns", "services"): (0, payload)}, calls))

    result = wireless.scan()

    assert result["supported"] is True
    assert result["error"] is None
    assert [service["address"] for service in result["services"]] == [
        "192.168.1.5:37099",
        "192.168.1.5:37123",
    ]
    assert result["services"][0]["connect"] is True
    assert result["services"][1]["pairing"] is True


def test_scan_reports_old_adb(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(wireless, "_adb", lambda *args: ["adb", *args])
    monkeypatch.setattr(
        wireless,
        "_run",
        lambda *args, **kwargs: (1, "adb: unknown command mdns"),
    )

    result = wireless.scan()

    assert result == {"services": [], "supported": False, "error": "adb: unknown command mdns"}


def test_connect_normalizes_and_reports_result(monkeypatch: pytest.MonkeyPatch) -> None:
    seen: list[tuple[str, ...]] = []

    def run(args: list[str], timeout: float = 15.0) -> tuple[int, str]:
        seen.append(tuple(args))
        target = args[-1]
        if target == "192.168.1.5:5555":
            return 0, f"connected to {target}"
        return 0, f"failed to connect to {target}: Connection refused"

    monkeypatch.setattr(wireless, "_adb", lambda *args: ["adb", *args])
    monkeypatch.setattr(wireless, "_run", run)

    assert wireless.connect("192.168.1.5") == {
        "ok": True,
        "address": "192.168.1.5:5555",
        "message": "connected to 192.168.1.5:5555",
    }
    failed = wireless.connect("192.168.1.9:6000")
    assert failed["ok"] is False
    assert failed["address"] == "192.168.1.9:6000"
    assert "refused" in failed["message"]


def test_pair_requires_explicit_port_and_numeric_code(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(wireless, "_adb", lambda *args: ["adb", *args])
    monkeypatch.setattr(
        wireless,
        "_run",
        lambda *args, **kwargs: (0, "Successfully paired to 192.168.1.5:37123"),
    )

    with pytest.raises(ValueError, match="带端口"):
        wireless.pair("192.168.1.5", "123456")
    with pytest.raises(ValueError, match="配对码"):
        wireless.pair("192.168.1.5:37123", "abc")

    result = wireless.pair("192.168.1.5:37123", "123456")
    assert result["ok"] is True
    assert result["address"] == "192.168.1.5:37123"


def test_enable_reads_wifi_ip_then_switches_tcpip(monkeypatch: pytest.MonkeyPatch) -> None:
    outputs: dict[tuple[str, ...], tuple[int, str]] = {
        ("shell", "ip", "route"): (
            0,
            "192.168.1.0/24 dev wlan0 proto kernel scope link src 192.168.1.5\n",
        ),
        ("tcpip", "5555"): (0, "restarting in TCP mode port: 5555"),
        ("connect", "192.168.1.5:5555"): (0, "connected to 192.168.1.5:5555"),
    }
    calls: list[tuple[str, ...]] = []
    monkeypatch.setattr(wireless, "_adb", lambda *args: ["adb", *args])
    monkeypatch.setattr(wireless, "_run", fake_run(outputs, calls))

    result = wireless.enable("R5CW13GQ7YR")

    assert result["ok"] is True
    assert result["address"] == "192.168.1.5:5555"
    assert any(call[-3:] == ("shell", "ip", "route") for call in calls)
    assert any(call[-2:] == ("tcpip", "5555") for call in calls)


def test_enable_without_wifi_ip_does_not_touch_tcpip(monkeypatch: pytest.MonkeyPatch) -> None:
    calls: list[tuple[str, ...]] = []
    monkeypatch.setattr(wireless, "_adb", lambda *args: ["adb", *args])
    monkeypatch.setattr(
        wireless,
        "_run",
        fake_run({("shell", "ip", "route"): (0, "")}, calls),
    )

    result = wireless.enable("usb-serial")

    assert result["ok"] is False
    assert result["address"] is None
    assert "Wi-Fi IP" in result["message"]
    assert all("tcpip" not in call for call in calls)


def test_normalize_address_defaults_port_and_rejects_junk() -> None:
    assert wireless.normalize_address("192.168.1.5") == "192.168.1.5:5555"
    assert wireless.normalize_address(" 10.0.0.8:37123 ") == "10.0.0.8:37123"
    with pytest.raises(ValueError, match="地址格式"):
        wireless.normalize_address("-l")
    with pytest.raises(ValueError, match="端口"):
        wireless.normalize_address("10.0.0.8:70000")
