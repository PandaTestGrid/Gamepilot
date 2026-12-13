"""Fake engine that dies on a position containing a stone at 0,0 (like a crashing build)."""

import os
import sys

from fake_engine import emit_search


def main():
    occupied = set()
    reading = False
    for raw in sys.stdin:
        line = raw.strip()
        if reading:
            if line == "DONE":
                reading = False
            else:
                x, y, _ = (int(part) for part in line.split(","))
                occupied.add((x, y))
            continue
        command = line.split()[0].upper() if line else ""
        if command == "START":
            occupied = set()
            print("OK", flush=True)
        elif command == "ABOUT":
            print('name="Crashy", version="0"', flush=True)
        elif command == "YXBOARD":
            occupied = set()
            reading = True
        elif command == "YXNBEST":
            if (0, 0) in occupied:
                os._exit(3)
            emit_search(occupied, int(line.split()[1]))
        elif command == "END":
            break


if __name__ == "__main__":
    main()
