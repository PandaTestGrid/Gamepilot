import json
from concurrent.futures import ThreadPoolExecutor

import numpy as np
import pytest

from gamepilot.nav import projects, store
from gamepilot.protocol import (
    METHOD_NAV_CAPTURE,
    METHOD_NAV_MAP_CREATE,
    METHOD_NAV_MAP_IMPORT,
    METHOD_NAV_MAP_LIST,
    METHOD_NAV_SCAN_START,
    METHOD_NAV_SCAN_STATUS,
    METHOD_NAV_SCAN_STOP,
)
from gamepilot.rpc import nav_image

from .test_rpc_nav import FakeServer, data_url
from .test_scan import FakeDeviceSession, clean_scans, rpc, wait_until, world_texture

__all__ = ["clean_scans", "rpc"]


@pytest.fixture
def isolated(tmp_path, monkeypatch):
    monkeypatch.setenv("GAMEPILOT_CONFIG_DIR", str(tmp_path))
    return tmp_path


def test_projects_trim_duplicates_and_concurrent_registry(isolated):
    assert projects.list_projects() == [{"id": "default", "name": "默认项目"}]
    created = projects.create("  Game One  ")
    assert created["name"] == "Game One"
    for name in ("game one", "默认项目", " ", "x" * 101, None):
        with pytest.raises(ValueError):
            projects.create(name)
    with ThreadPoolExecutor(max_workers=2) as pool:
        list(pool.map(projects.create, ["A", "B"]))
    assert len(projects.list_projects()) == 4
    with pytest.raises(ValueError):
        projects.require_project("missing")


def test_legacy_read_default_no_migration_and_list_isolation(isolated):
    image = np.zeros((80, 100, 3), np.uint8)
    legacy = store.create_from_image("legacy", image)
    directory = store.map_directory(legacy.id)
    path = directory / store.META_NAME
    document = json.loads(path.read_text(encoding="utf-8"))
    document.pop("projectId")
    path.write_text(json.dumps(document), encoding="utf-8")
    before = {name: (directory / name).read_bytes() for name in (store.META_NAME, store.IMAGE_NAME)}
    project = projects.create("Game")
    new = store.create_from_image("new", image, project_id=project["id"])
    assert store.load_map(legacy.id)[0].project_id == "default"
    assert [item["id"] for item in store.list_maps("default")] == [legacy.id]
    assert [item["id"] for item in store.list_maps(project["id"])] == [new.id]
    assert len(store.list_maps()) == 2
    assert {name: (directory / name).read_bytes() for name in before} == before


def test_rpc_capture_create_import_and_copy_project(rpc, tmp_path):
    methods, manager = rpc
    project = methods["nav.project.create"]({"name": " Game "})["project"]
    assert methods["nav.project.list"]({})["projects"][-1] == project
    source = FakeDeviceSession()
    image = world_texture(100, 100)
    source.push(image)
    manager.sessions["dev"] = source
    captured = methods[METHOD_NAV_CAPTURE]({"deviceId": "dev"})
    created = methods[METHOD_NAV_MAP_CREATE]({"name": "captured", "image": captured["image"], "projectId": project["id"]})["map"]
    assert created["projectId"] == project["id"]
    imported = methods[METHOD_NAV_MAP_IMPORT]({"name": "import", "path": str(store.map_directory(created["id"]) / store.IMAGE_NAME), "projectId": project["id"]})["map"]
    assert imported["projectId"] == project["id"]
    copy_server = FakeServer()
    nav_image.register(copy_server)
    assert "nav.image.saveCopy" not in copy_server.methods
    assert len(methods[METHOD_NAV_MAP_LIST]({"projectId": project["id"]})["maps"]) == 2
    assert methods[METHOD_NAV_MAP_LIST]({"projectId": "default"})["maps"] == []
    with pytest.raises(ValueError):
        methods[METHOD_NAV_MAP_CREATE]({"name": "bad", "image": data_url(image), "projectId": "unknown"})


def test_scan_bound_to_start_project_not_stop_selection(rpc):
    methods, manager = rpc
    first, second = projects.create("first"), projects.create("second")
    source = FakeDeviceSession()
    source.push(world_texture(100, 100))
    manager.sessions["dev"] = source
    scan_id = methods[METHOD_NAV_SCAN_START]({"deviceId": "dev", "roi": [0, 0, 1, 1], "projectId": first["id"]})["scanId"]
    assert wait_until(lambda: methods[METHOD_NAV_SCAN_STATUS]({"scanId": scan_id})["placed"] == 1)
    saved = methods[METHOD_NAV_SCAN_STOP]({"scanId": scan_id, "name": "scan", "projectId": second["id"]})["map"]
    assert saved["projectId"] == first["id"]
    assert store.list_maps(second["id"]) == []


def test_target_follow_registry_is_seeded_once_then_independent(isolated):
    first = projects.create("demo")
    seeded = projects.list_projects("target-follow")
    assert seeded == [{"id": "default", "name": "默认项目"}, first]
    # Later projects of either kind never leak into the other registry.
    map_only = projects.create("only-map")
    follow_only = projects.create("only-follow", "target-follow")
    assert map_only not in projects.list_projects("target-follow")
    assert follow_only not in projects.list_projects()
    assert projects.list_projects("target-follow")[-1] == follow_only
    # Names are unique per registry, so the same name can exist in both.
    assert projects.create("only-map", "target-follow")["name"] == "only-map"
    with pytest.raises(ValueError):
        projects.create("only-map")


def test_target_follow_projects_cannot_own_maps_and_kind_is_validated(isolated):
    follow = projects.create("follow", "target-follow")
    with pytest.raises(ValueError):
        projects.require_project(follow["id"])
    with pytest.raises(ValueError):
        projects.list_projects("unknown")
    with pytest.raises(ValueError):
        projects.create("x", "unknown")


def test_rpc_project_list_and_create_take_a_kind(rpc):
    methods, _manager = rpc
    follow = methods["nav.project.create"]({"name": "follow", "kind": "target-follow"})["project"]
    assert methods["nav.project.list"]({"kind": "target-follow"})["projects"][-1] == follow
    assert follow not in methods["nav.project.list"]({})["projects"]
