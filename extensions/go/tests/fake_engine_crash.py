"""Fake engine that dies on a position containing a stone at A1 (like a crashing build)."""

from fake_engine import serve

if __name__ == "__main__":
    serve("Crashy", poison="A1")
