"""Fake ``katago analysis``: speaks the real JSON protocol with deterministic answers.

Environment: FAKE_MODE (normal, silent, hang, error, badjson, occupied, empty, stale, pass,
weird), FAKE_WINRATE (Black's winrate for the best move, default 0.62), FAKE_LOG (file that
receives every request line).
"""

import json
import os
import sys

COLUMNS = "ABCDEFGHJKLMNOPQRST"


def vertex(x, y, size):
    return f"{COLUMNS[x]}{size - y}"


def parse(text):
    return COLUMNS.index(text[0]), int(text[1:])


def candidates(query):
    """Empty points ordered by distance to the centre (ties by row, column)."""
    size = query["boardXSize"]
    taken = {stone[1] for stone in query["initialStones"]}
    centre = (size - 1) / 2
    points = [
        (abs(x - centre) + abs(y - centre), y, x)
        for y in range(size)
        for x in range(size)
        if vertex(x, y, size) not in taken
    ]
    points.sort()
    return [vertex(x, y, size) for _, y, x in points]


def answer(query, mode):
    pool = candidates(query)[:16]
    names = pool[:6]
    rate = float(os.environ.get("FAKE_WINRATE", "0.62"))
    if mode == "occupied":
        names = [query["initialStones"][0][1], *names]
    if mode == "pass":
        names = ["pass", *names[:2]]
    infos = []
    for order, name in enumerate(names):
        pv = [name, *pool[order + 1 : order + 11]]
        infos.append(
            {
                "move": name,
                "order": order,
                "visits": 40 - 5 * order,
                "winrate": round(rate - 0.01 * order, 4),
                "scoreLead": 3.5 - order,
                "prior": 0.2,
                "pv": pv,
            }
        )
    if mode == "weird":
        infos[1]["pv"] = [names[1], "Z99"]
    if mode == "empty":
        infos = []
    return {
        "id": query["id"],
        "isDuringSearch": False,
        "turnNumber": 0,
        "moveInfos": infos,
        "rootInfo": {
            "currentPlayer": query["initialPlayer"],
            "visits": min(query["maxVisits"], 100),
            "winrate": rate,
            "scoreLead": 3.5,
            "scoreMean": 3.5,
        },
    }


def serve(name="Fake KataGo", poison=None):
    mode = os.environ.get("FAKE_MODE", "normal")
    log = os.environ.get("FAKE_LOG")
    pending = None
    for raw in sys.stdin:
        if log:
            with open(log, "a", encoding="utf-8") as handle:
                handle.write(raw)
        request = json.loads(raw)
        action = request.get("action")
        if action == "query_version":
            print(json.dumps({"id": request["id"], "action": action, "version": name}), flush=True)
        elif action == "terminate":
            print(json.dumps({"id": request["id"], "action": action}), flush=True)
            if pending is not None:
                print(json.dumps(answer(pending, "normal")), flush=True)
                pending = None
        elif poison and any(stone[1] == poison for stone in request["initialStones"]):
            os._exit(3)
        elif mode == "silent":
            continue
        elif mode == "hang":
            pending = request
        elif mode == "error":
            print(
                json.dumps(
                    {"id": request["id"], "error": "Must be a integer or half-integer", "field": "rules"}
                ),
                flush=True,
            )
        elif mode == "badjson":
            print("this is not json", flush=True)
        else:
            if mode == "stale":
                print(json.dumps(answer({**request, "id": "old-query"}, "normal")), flush=True)
            print(json.dumps(answer(request, mode)), flush=True)


if __name__ == "__main__":
    serve()
