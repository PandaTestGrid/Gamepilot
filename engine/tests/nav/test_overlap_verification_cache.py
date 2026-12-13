"""Memoization is exact, feed-local, capacity-limited and never evidence."""

from concurrent.futures import ThreadPoolExecutor

import numpy as np
import pytest

from gamepilot.nav import overlap_verification_cache as cache


def _inputs():
    a = np.arange(64, dtype=np.uint8).reshape(8, 8)
    return a, np.ones(a.shape, bool), a.copy()


def test_exact_copies_and_none_hit_only_inside_scope():
    calls = []

    @cache.memoized_overlap
    def verify(a, mask, b):
        calls.append(1)
        return None

    values = _inputs()
    verify(*values)
    verify(*values)
    assert len(calls) == 2
    with cache.overlap_verification_scope():
        assert verify(*values) is None
        assert verify(*(a.copy() for a in values)) is None
    assert len(calls) == 3
    with cache.overlap_verification_scope():
        verify(*values)
    assert len(calls) == 4
    assert verify.__name__ == 'verify'
    assert hasattr(verify, '__wrapped__')


def test_every_byte_shape_dtype_and_option_participates():
    calls = []

    @cache.memoized_overlap
    def verify(a, mask, b, **kwargs):
        calls.append(1)
        return float(len(calls))

    a, mask, b = _inputs()
    with cache.overlap_verification_scope():
        assert verify(a, mask, b, allow_sparse=True) == 1
        assert verify(a, mask, b, allow_sparse=True) == 1
        b[0, 0] += 1
        assert verify(a, mask, b, allow_sparse=True) == 2
        assert verify(a, mask, b, allow_sparse=False) == 3
        mask[0, 0] = False
        assert verify(a, mask, b, allow_sparse=False) == 4
        assert verify(a.reshape(4, 16), mask.reshape(4, 16), b.reshape(4, 16)) == 5
        assert verify(a.astype(np.int8), mask, b.astype(np.int8)) == 6
        assert verify(a, mask, b, option=1) == 7
        assert verify(a, mask, b, option=True) == 8
        assert verify(a, mask, b, unsupported=[]) == 9
        assert verify(a, mask, b, unsupported=[]) == 10


def test_nested_scopes_and_exception_restore_parent():
    calls = []

    @cache.memoized_overlap
    def verify(*args):
        calls.append(1)
        return len(calls)

    with cache.overlap_verification_scope():
        assert verify(*_inputs()) == 1
        with pytest.raises(RuntimeError), cache.overlap_verification_scope():
            assert verify(*_inputs()) == 2
            raise RuntimeError('cancelled')
        assert verify(*_inputs()) == 1
    assert cache._ACTIVE.get() is None


def test_recursive_decorated_calls_keep_the_same_scope():
    calls = []

    @cache.memoized_overlap
    def verify(a, mask, b, depth=0):
        calls.append(depth)
        return verify(a, mask, b, depth=depth - 1) if depth else .9

    @cache.verification_scope
    def feed():
        assert verify(*_inputs(), depth=1) == .9
        assert verify(*_inputs(), depth=1) == .9
        assert verify(*_inputs(), depth=0) == .9

    feed()
    assert calls == [1, 0]
    feed()
    assert calls == [1, 0, 1, 0]


def test_budget_refusal_and_entry_limit(monkeypatch):
    calls = []

    @cache.memoized_overlap
    def verify(*args):
        calls.append(1)
        return len(calls)

    monkeypatch.setattr(cache, '_MAX_ENTRIES', 2)
    monkeypatch.setattr(cache, '_MAX_BYTES', 192)
    a, mask, b = _inputs()
    with cache.overlap_verification_scope():
        assert verify(a, mask, b) == 1
        assert verify(a, mask, b) == 1
        b[0, 0] += 1
        assert verify(a, mask, b) == 2
        assert verify(a, mask, b) == 3
        assert cache._ACTIVE.get().byte_count == 192
    monkeypatch.setattr(cache, '_MAX_BYTES', 1000)
    with cache.overlap_verification_scope():
        for i in range(3):
            b[0, 0] = i
            verify(a, mask, b)
        assert len(cache._ACTIVE.get().entries) == 2


def test_threads_have_isolated_scopes():
    @cache.memoized_overlap
    def verify(*args):
        return object()

    @cache.verification_scope
    def worker(_):
        first = verify(*_inputs())
        assert verify(*_inputs()) is first
        return first

    with ThreadPoolExecutor(max_workers=2) as pool:
        results = list(pool.map(worker, range(4)))
    assert len({id(item) for item in results}) == 4
