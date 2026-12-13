"""Fake UCI engine that dies on a position containing CRASH (like Pikafish on illegal positions)."""

import sys

from fake_engine import emit_search


def main():
    crash = False
    for raw in sys.stdin:
        line = raw.strip()
        if line == "uci":
            print("id name Crashy", flush=True)
            print("uciok", flush=True)
        elif line == "isready":
            print("readyok", flush=True)
        elif line.startswith("position"):
            crash = "CRASH" in line
        elif line.startswith("go"):
            if crash:
                sys.exit(3)
            emit_search(2)
        elif line == "quit":
            break


if __name__ == "__main__":
    main()
