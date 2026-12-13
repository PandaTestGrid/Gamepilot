"""RPC wiring tests stub runtime/session only."""
from types import SimpleNamespace

import pytest

from gamepilot.rpc import nav_target


def test_register_target_rpc_routes_and_heartbeat(monkeypatch):
    calls = []
    run = SimpleNamespace(heartbeat=lambda: calls.append('heartbeat'), snapshot=lambda: {'runId': 'r'},
                          stop=lambda: {'runId': 'r', 'active': False},
                          configure=lambda params: {'runId': 'r', 'minScore': params['minScore']})
    class Runtime:
        def start(self, session, device_id, params):
            calls.append((session, device_id, params))
            return {'runId': 'r'}
        def get(self, run_id):
            assert run_id == 'r'
            return run
    monkeypatch.setattr(nav_target, 'TargetManager', Runtime)
    methods = {}
    class Server:
        def method(self, name):
            def add(callback):
                methods[name] = callback
                return callback
            return add
    nav_target.register(Server(), SimpleNamespace(get=lambda device: 'session-' + device))
    assert set(methods) == {'nav.target.start', 'nav.target.status', 'nav.target.stop', 'nav.target.configure'}
    assert methods['nav.target.configure']({'runId': 'r', 'minScore': .8}) == {'runId': 'r', 'minScore': .8}
    params = {'deviceId': 'd'}
    assert methods['nav.target.start'](params) == {'runId': 'r'}
    assert calls[0] == ('session-d', 'd', params)
    assert methods['nav.target.status']({'runId': 'r'}) == {'runId': 'r'}
    assert calls[-1] == 'heartbeat'
    assert not methods['nav.target.stop']({'runId': 'r'})['active']
    with pytest.raises(ValueError):
        methods['nav.target.start']({})
