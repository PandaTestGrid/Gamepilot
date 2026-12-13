"""Internal recognition codes must not leak through runtime status errors."""
import pytest

from gamepilot.nav.target_messages import target_lost_message
from gamepilot.nav.target_runtime import TargetRun, parse_request

from .test_follow_runtime import Session, wait_for
from .test_target_runtime import Tracker


@pytest.mark.parametrize("reason", ["low_confidence", "ambiguous", "resolution_changed", "template_out_of_bounds", "vendor_code", None, {}])
def test_target_failure_codes_have_chinese_messages(reason):
    message = target_lost_message(reason)
    assert any("\u4e00" <= character <= "\u9fff" for character in message)
    if isinstance(reason, str):
        assert reason not in message


def test_low_confidence_runtime_stops_and_keeps_machine_reason_only_in_observation():
    class Missing(Tracker):
        def match(self, image):
            return {"found": False, "reason": "low_confidence", "score": .4}

    session = Session()
    config = parse_request({"targetRoi": [.2, .2, .1, .1], "centerOnly": True,
                            "camera": {"roi": [.5, .3, .2, .2], "invertX": True, "maxStep": .04}})
    run = TargetRun(session, "message-test", config, tracker_factory=Missing)
    try:
        run.start()
        wait_for(lambda: not run.active)
        snapshot = run.snapshot()
        assert snapshot["state"] == "lost"
        assert "未找到目标标记" in snapshot["error"]
        assert "low_confidence" not in snapshot["error"]
        assert snapshot["observation"]["reason"] == "low_confidence"
        assert all(event["type"] == "release" for _, event in session.events)
    finally:
        run.stop()
