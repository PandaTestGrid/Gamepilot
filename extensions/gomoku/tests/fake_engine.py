"""Deterministic Piskvork engine that mimics Rapfi's wire format for the runtime/worker tests.

Behaviour switches (environment): FAKE_MODE = normal | nosearch | silent | error | flaky,
FAKE_EVAL = score text of the best line (default ``40``), FAKE_LOG = file that receives every
command line the engine reads (so tests can assert on the protocol).
"""

import os
import sys

PREFERRED = [(8, 7), (7, 7), (6, 7), (7, 8), (7, 6), (9, 7)]
LETTERS = "ABCDEFGHIJKLMNO"


def label(x, y):
    return f"{LETTERS[x]}{y + 1}"


def pv_text(moves):
    return " ".join(label(x, y) for x, y in moves)


def pick_moves(occupied, count):
    free = [move for move in PREFERRED if move not in occupied]
    return free[:count]


def emit_search(occupied, multipv):
    mode = os.environ.get("FAKE_MODE", "normal")
    best_eval = os.environ.get("FAKE_EVAL", "40")
    moves = pick_moves(occupied, max(multipv, 1))
    if mode == "nosearch":
        print(f"{moves[0][0]},{moves[0][1]}", flush=True)
        return
    best = moves[0]
    follow = [(2, 2), (3, 3), (4, 4), (5, 5), (10, 10), (11, 11), (12, 12), (13, 13), (14, 14), (0, 14)]
    follow = [m for m in follow if m not in occupied]
    print("MESSAGE OptiTime 900ms | MaxTime 990ms", flush=True)
    if multipv > 1:
        # An early iteration: rows arrive in the engine's stale order.
        for rank, move in enumerate(reversed(moves), 1):
            print(
                f"MESSAGE ({rank}) {10 * rank} | 5-7 | {pv_text([move, follow[0]])}",
                flush=True,
            )
    print(f"MESSAGE Depth 5-7 | Eval 30 | Time 1ms | {pv_text([moves[-1], follow[0]])}", flush=True)
    if multipv > 1:
        # Final iteration, rows still in pre-sort order: runner-up first, best last.
        ordered = moves[1:] + moves[:1]
        for rank, move in enumerate(ordered, 1):
            value = best_eval if move == best else str(20 - 20 * moves.index(move))
            print(
                f"MESSAGE ({rank}) {value} | 12-20 | {pv_text([move, *follow[:9]])}",
                flush=True,
            )
    print(
        f"MESSAGE Depth 12-20 | Eval {best_eval} | Time 24ms | {pv_text([best, *follow[:9]])}",
        flush=True,
    )
    print(
        f"MESSAGE Speed 61K | Depth 12-20 | Eval {best_eval} | Node 1500K | Time 25ms",
        flush=True,
    )
    print(f"{best[0]},{best[1]}", flush=True)


def main():
    mode = os.environ.get("FAKE_MODE", "normal")
    log = os.environ.get("FAKE_LOG")
    occupied = set()
    stones = []
    reading_board = False
    drop_about = False
    for raw in sys.stdin:
        line = raw.strip()
        if not line:
            continue
        if log:
            with open(log, "a", encoding="utf-8") as handle:
                handle.write(line + "\n")
        if reading_board:
            if line == "DONE":
                reading_board = False
                occupied = {(x, y) for x, y, _ in stones}
            else:
                x, y, owner = (int(part) for part in line.split(","))
                stones.append((x, y, owner))
            continue
        command = line.split()[0].upper()
        if command == "START":
            stones = []
            print("OK", flush=True)
        elif command == "ABOUT":
            if drop_about:
                drop_about = False
                continue
            print('name="Fake Rapfi", version="0.0", author="GamePilot tests"', flush=True)
        elif command == "YXBOARD":
            stones = []
            reading_board = True
        elif command == "YXNBEST":
            if mode == "silent":
                continue
            if mode == "error":
                print("ERROR Unsupported rule", flush=True)
                continue
            emit_search(occupied, int(line.split()[1]))
            drop_about = mode == "flaky"
        elif command in {"STOP", "YXSTOP"}:
            continue
        elif command == "END":
            break


if __name__ == "__main__":
    main()
