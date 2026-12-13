"""Manual real-model smoke: uv run python tests/segmentation_smoke.py."""
import base64
import json
from pathlib import Path

from gamepilot.core.segmentation import service

root = Path(__file__).resolve().parents[2] / "artifacts" / "semantic-validation"
image = "data:image/png;base64," + base64.b64encode((root / "forest_near-input.png").read_bytes()).decode()
try:
    for mode in ("yoloe", "semantic"):
        print(json.dumps(service.status(mode), ensure_ascii=False), flush=True)
        request = {"image": image, "targetId": "smoke", "mode": mode, "conf": .1}
        if mode == "yoloe":
            request["textPrompts"] = [{"label": word, "text": word} for word in ("ground", "road", "stairs", "wall", "rock", "tree", "person")]
        result = service.estimate(request)
        print(json.dumps({k: v for k, v in result.items() if k != "maskImage"}, ensure_ascii=False), flush=True)
        assert result["maskImage"].startswith("data:image/png;base64,")
    visual = service.estimate({"image": image, "targetId": "visual-smoke", "mode": "yoloe", "conf": .01, "examples": [{"label": "obstacle", "rect": [.3, .2, .4, .7]}]})
    print(json.dumps({k: v for k, v in visual.items() if k != "maskImage"}, ensure_ascii=False), flush=True)
finally:
    service.release()
