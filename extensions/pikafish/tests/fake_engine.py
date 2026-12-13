"""Minimal deterministic UCI engine used by the runtime/worker tests."""

import sys


def emit_search(multipv):
    moves = ["h2e2", "b2e2", "h2h9"]
    for index in range(multipv):
        print("info string fake engine searching", flush=True)
        print(
            f"info depth 12 seldepth 15 multipv {index + 1} score cp {25 - index * 7} "
            f"nodes {1200 * (index + 1)} nps 61000 time 20 pv {moves[index]} h7e7",
            flush=True,
        )
    print("bestmove h2e2 ponder h7e7", flush=True)


def main():
    multipv = 3
    for raw in sys.stdin:
        line = raw.strip()
        if not line:
            continue
        if line == "uci":
            print("id name Fake Pikafish", flush=True)
            print("id author GamePilot tests", flush=True)
            print("option name EvalFile type string default <empty>", flush=True)
            print("uciok", flush=True)
        elif line == "isready":
            print("readyok", flush=True)
        elif line.startswith("setoption name MultiPV value"):
            try:
                multipv = max(1, int(line.rsplit(" ", 1)[1]))
            except ValueError:
                multipv = 3
        elif line.startswith(("setoption", "position")):
            continue
        elif line.startswith("go"):
            emit_search(multipv)
        elif line == "stop":
            print("bestmove h2e2 ponder h7e7", flush=True)
        elif line == "quit":
            break


if __name__ == "__main__":
    main()
