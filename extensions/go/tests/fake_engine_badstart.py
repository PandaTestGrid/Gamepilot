"""Fake engine that dies before answering START (like an AVX2 build on a CPU without AVX2)."""

import sys

sys.stderr.write("illegal instruction\n")
sys.exit(0xC000001D)
