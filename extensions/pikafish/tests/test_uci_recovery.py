from pathlib import Path

import pytest

from pikafish_uci.uci import UciEngine

HERE = Path(__file__).parent
GOOD = "rnbakabnr/9/1c5c1/p1p1p1p1p/9/9/P1P1P1P1P/1C5C1/9/RNBAKABNR w - - 0 1"


def test_engine_respawns_immediately_after_crashing_on_an_impossible_position():
    engine = UciEngine(HERE / "fake_engine_crash.py", threads=1, hash_mb=16, multipv=2)
    try:
        assert engine.analyze(GOOD, depth=6).bestmove == "h2e2"
        with pytest.raises(RuntimeError):
            engine.analyze("CRASH", depth=6)
        # 紧接着的下一次请求必须能用重新拉起的引擎完成，不能再写进正在关闭的管道。
        assert engine.analyze(GOOD, depth=6).bestmove == "h2e2"
        with pytest.raises(RuntimeError):
            engine.analyze("CRASH", depth=6)
        assert engine.analyze(GOOD, depth=6).bestmove == "h2e2"
    finally:
        engine.close()
