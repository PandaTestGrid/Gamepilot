"""Engine response parsing and query building (no process)."""

import pytest
from go_katago.analysis import EngineError, build_query, parse_response
from helpers import SMALL


def info(move, order, **extra):
    base = {
        "move": move, "order": order, "visits": 10, "winrate": 0.5,
        "scoreLead": 1.0, "pv": [move],
    }  # fmt: skip
    base.update(extra)
    return base


def response(infos=None, **root):
    rootinfo = {"winrate": 0.55, "scoreLead": 2.5, "visits": 100}
    rootinfo.update(root)
    return {"id": "q1", "moveInfos": infos if infos is not None else [info("E5", 0)], "rootInfo": rootinfo}


def test_candidates_are_sorted_by_order_and_converted():
    candidates, winrate, lead, visits = parse_response(
        response([info("C3", 2), info("E5", 0, pv=["E5", "pass", "D4"]), info("pass", 1)]),
        tuple(SMALL),
    )
    assert [c.move for c in candidates] == [(4, 4), "pass", (2, 6)]
    assert candidates[0].pv == [(4, 4), "pass", (3, 5)]
    assert (winrate, lead, visits) == (0.55, 2.5, 100)


def test_pv_is_truncated_to_eight_moves():
    pv = ["E5", "D5", "D6", "E6", "F6", "F5", "F4", "E4", "D4", "C4"]
    candidates, *_ = parse_response(response([info("E5", 0, pv=pv)]), tuple(SMALL))
    assert len(candidates[0].pv) == 8


def test_missing_pv_falls_back_to_the_move():
    entry = info("E5", 0)
    del entry["pv"]
    candidates, *_ = parse_response(response([entry]), tuple(SMALL))
    assert candidates[0].pv == [(4, 4)]


def test_tiny_float_error_in_winrate_is_clamped():
    candidates, winrate, *_ = parse_response(
        response([info("E5", 0, winrate=1.0000001)], winrate=-0.0000001), tuple(SMALL)
    )
    assert candidates[0].winrate == 1.0 and winrate == 0.0


@pytest.mark.parametrize(
    "bad",
    [
        {},
        {"rootInfo": {}, "moveInfos": []},
        {"rootInfo": [], "moveInfos": [info("E5", 0)]},
        response([]),
        response(["E5"]),
        response([info("E5", 0, winrate=1.5)]),
        response([info("E5", 0, winrate=None)]),
        response([info("E5", 0, winrate=True)]),
        response([info("E5", 0, scoreLead=float("nan"))]),
        response([info("E5", 0, visits=-1)]),
        response([info("E5", 0, visits=1.5)]),
        response([info("E5", "first")]),
        response([info("E5", 0, pv="E5")]),
        response([info("E5", 0, pv=["E5", "Z5"])]),
        response([info("K5", 0)]),
        response([info("I5", 0)]),
        response([info("C7", 0)]),  # occupied by black in SMALL
        response([{**info("E5", 0), "move": 7}]),
        response(winrate=2),
        response(visits="100"),
        response(scoreLead=None),
    ],
)
def test_bad_responses_raise_engine_error(bad):
    with pytest.raises(EngineError):
        parse_response(bad, tuple(SMALL))


def test_build_query_shape():
    query = build_query(
        "q9", tuple(SMALL), "white", komi=0.5, rules="japanese", visits=7, timeout_ms=1500
    )
    assert query == {
        "id": "q9",
        "initialStones": [["B", "C7"], ["W", "G3"]],
        "moves": [],
        "initialPlayer": "W",
        "rules": "japanese",
        "komi": 0.5,
        "boardXSize": 9,
        "boardYSize": 9,
        "maxVisits": 7,
        "analyzeTurns": [0],
        "includeOwnership": False,
        "includePolicy": False,
        "overrideSettings": {"maxTime": 1.5, "reportAnalysisWinratesAs": "BLACK"},
    }
