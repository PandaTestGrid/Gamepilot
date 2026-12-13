"""UCI engine that never answers a search, for read-timeout tests."""

import sys


def main():
    for raw in sys.stdin:
        line = raw.strip()
        if line == "uci":
            print("id name Silent Pikafish", flush=True)
            print("uciok", flush=True)
        elif line == "isready":
            print("readyok", flush=True)
        elif line == "quit":
            break


if __name__ == "__main__":
    main()
