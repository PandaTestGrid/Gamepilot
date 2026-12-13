import io
import json
from pathlib import Path

import cv2
import numpy as np
import pytest

from gamepilot.core import workflow_annotations
from gamepilot.rpc.stdio import RpcServer


def request(root: Path, **params: object) -> dict:
    output = io.StringIO()
    server = RpcServer(io.StringIO(), output)
    server.handle_line(json.dumps({"jsonrpc": "2.0", "id": 1, "method": "recognizer.annotations.save", "params": {"workflowRoot": str(root), "label": "data", **params}}))
    return next(json.loads(line) for line in output.getvalue().splitlines() if json.loads(line).get("id") == 1)


def test_pooled_images_and_compact_response(tmp_path: Path) -> None:
    import base64

    ok, png = cv2.imencode(".png", np.zeros((10, 10, 3), dtype=np.uint8))
    assert ok
    image = "data:image/png;base64," + base64.b64encode(png).decode()
    reply = request(tmp_path, images=[image], includeImages=False, annotations=[{"rect": [0, 0, .5, .5], "imageId": 0}, {"rect": [.5, .5, .5, .5], "imageId": 0}])
    assert "error" not in reply, reply
    assert reply["result"]["count"] == 2
    assert all("image" not in item and "imageId" not in item for item in reply["result"]["annotations"])
    assert workflow_annotations.load(str(tmp_path), "data")["count"] == 2


@pytest.mark.parametrize("index", [-1, 1, True, "0", None])
def test_bad_reference_does_not_commit(tmp_path: Path, index: object) -> None:
    reply = request(tmp_path, images=["unused"], annotations=[{"imageId": index, "rect": [0, 0, 1, 1]}])
    assert "error" in reply
    assert not (tmp_path / "annotations.json").exists()
