"""Crash recovery and AVX2 -> SSE fallback, driven by fake engines."""

from pathlib import Path

import pytest
from gomoku_rapfi.piskvork import EngineExited
from gomoku_rapfi.runtime import Runtime
from helpers import MIDGAME, make_board

HERE = Path(__file__).resolve().parent
FAKE = HERE / "fake_engine.py"
CRASH = HERE / "fake_engine_crash.py"
BAD_START = HERE / "fake_engine_badstart.py"
POISON = make_board(black=[(0, 0)], white=[(8, 8)])
GOOD = {"board": MIDGAME, "side": "black", "depth": 8, "multipv": 2, "timeout_ms": 800}


def poison_request():
    return {**GOOD, "board": POISON}


def test_engine_respawns_immediately_after_crashing_on_a_poison_position(tmp_path):
    instance = Runtime(tmp_path / "engine", CRASH)
    try:
        assert instance.infer("rapfi-gomoku", GOOD)["bestMove"] == {"x": 8, "y": 7}
        with pytest.raises(EngineExited, match="engine process exited"):
            instance.infer("rapfi-gomoku", poison_request())
        # the very next request must use a freshly started engine
        assert instance.infer("rapfi-gomoku", GOOD)["bestMove"] == {"x": 8, "y": 7}
        with pytest.raises(EngineExited):
            instance.infer("rapfi-gomoku", poison_request())
        assert instance.infer("rapfi-gomoku", GOOD)["bestMove"] == {"x": 8, "y": 7}
    finally:
        instance.close()


def test_a_dead_engine_is_restarted_once_within_the_same_request(tmp_path):
    instance = Runtime(tmp_path / "engine", CRASH)
    try:
        instance.infer("rapfi-gomoku", GOOD)
        engine = instance._engine
        engine._process.kill()
        engine._process.wait(timeout=10)
        result = instance.infer("rapfi-gomoku", GOOD)
        assert result["bestMove"] == {"x": 8, "y": 7}
    finally:
        instance.close()


def test_falls_back_to_the_second_binary_when_the_first_cannot_start(tmp_path):
    instance = Runtime(tmp_path / "engine", [BAD_START, FAKE])
    try:
        engine = instance._engine_instance()
        assert engine.variant == BAD_START
        assert instance.infer("rapfi-gomoku", GOOD)["bestMove"] == {"x": 8, "y": 7}
        assert engine.variant == FAKE
        # the choice is remembered: later requests do not retry the broken binary
        assert instance.infer("rapfi-gomoku", GOOD)["bestMove"] == {"x": 8, "y": 7}
        assert engine.variant == FAKE
    finally:
        instance.close()


def test_every_binary_failing_surfaces_the_exit_reason(tmp_path):
    instance = Runtime(tmp_path / "engine", [BAD_START, BAD_START])
    try:
        with pytest.raises(EngineExited, match="illegal instruction"):
            instance.infer("rapfi-gomoku", GOOD)
    finally:
        instance.close()


def test_a_confirmed_binary_is_never_replaced_after_a_later_crash(tmp_path):
    instance = Runtime(tmp_path / "engine", [CRASH, FAKE])
    try:
        assert instance.infer("rapfi-gomoku", GOOD)["engine"]["name"] == "Crashy"
        with pytest.raises(EngineExited):
            instance.infer("rapfi-gomoku", poison_request())
        assert instance._engine.variant == CRASH
        assert instance.infer("rapfi-gomoku", GOOD)["engine"]["name"] == "Crashy"
    finally:
        instance.close()


def test_an_unconfirmed_binary_that_dies_during_its_first_search_is_replaced(tmp_path):
    instance = Runtime(tmp_path / "engine", [CRASH, FAKE])
    try:
        result = instance.infer("rapfi-gomoku", poison_request())
        assert result["engine"]["name"] == "Fake Rapfi"
        assert instance._engine.variant == FAKE
    finally:
        instance.close()
