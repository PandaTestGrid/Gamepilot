"""Adaptive proposal offsets never consume or acknowledge buffered bridges."""
from gamepilot.nav.speculative_window import SpeculativeWindow


def test_two_failures_quarter_next_window_and_success_recovers_additively():
    window = SpeculativeWindow(32)
    assert window.attempts(32, 0) == (32, 16)
    window.rejected(32)
    window.rejected(16)
    assert window.limit == 8
    assert window.attempts(32, 0) == (8, 4)
    window.accepted(8)
    assert window.limit == 9
    assert window.attempts(30, 0) == (9, 4)


def test_selector_bound_small_window_and_oldest_fallback_remain_possible():
    window = SpeculativeWindow(32)
    assert window.attempts(0, 0) == ()
    assert window.attempts(2, 0) == (2,)
    window.rejected(2)
    assert window.attempts(32, 0) == (1,)
    window.rejected(1)
    assert window.limit == 1
    window.accepted(1)
    assert window.attempts(1, 0) == (1,)


def test_epoch_resets_only_in_consumer_and_does_not_carry_failed_window():
    window = SpeculativeWindow(32)
    window.attempts(32, 0)
    window.rejected(8)
    assert window.limit == 4
    assert window.attempts(20, 1) == (20, 10)
    assert window.limit == 32
