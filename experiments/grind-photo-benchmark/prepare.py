"""Download only the frozen public normalized JPEGs, verify Git blob hashes.
No user images, no third-party code execution, no image redistribution.
Requires numpy and opencv-python-headless in the disposable benchmark environment.
"""
import base64
import hashlib
import json
from pathlib import Path
import sys
import urllib.request

import cv2
import numpy as np

ROOT = Path(__file__).resolve().parent
manifest = json.loads((ROOT / "manifest.json").read_text())
assert manifest["source"] == "jantielens/coffee-grind-size-analyzer"
assert manifest["commit"] == "fba8a07e4b08a244ec144d19fdfd84bf964368d0"
assert len(manifest["images"]) == 20
assert len(sys.argv) == 2
output = []
for item in manifest["images"]:
    url = "https://raw.githubusercontent.com/" + manifest["source"] + "/" + manifest["commit"] + "/" + item["path"]
    with urllib.request.urlopen(url, timeout=30) as response:
        raw = response.read(2_000_001)
    if len(raw) > 2_000_000:
        raise ValueError("unexpected JPEG size")
    blob = hashlib.sha1(b"blob " + str(len(raw)).encode("ascii") + b"\0" + raw).hexdigest()
    if blob != item["blob"]:
        raise ValueError("Git blob mismatch: " + item["id"])
    bgr = cv2.imdecode(np.frombuffer(raw, dtype=np.uint8), cv2.IMREAD_COLOR)
    if bgr is None or bgr.shape != (1900, 1400, 3):
        raise ValueError("unexpected normalized image geometry: " + item["id"])
    gray = cv2.cvtColor(bgr, cv2.COLOR_BGR2GRAY)
    hsv = cv2.cvtColor(bgr, cv2.COLOR_BGR2HSV)
    lab = cv2.cvtColor(bgr, cv2.COLOR_BGR2LAB)
    # Author-inspired threshold on published JPEG, not an exact raw replay.
    combined = cv2.addWeighted(255 - lab[:, :, 0], .6, hsv[:, :, 1], .4, 0)
    binary = cv2.adaptiveThreshold(combined, 255, cv2.ADAPTIVE_THRESH_GAUSSIAN_C,
                                  cv2.THRESH_BINARY, 71, -8)
    kernel = cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (3, 3))
    binary = cv2.morphologyEx(binary, cv2.MORPH_OPEN, kernel)
    binary = cv2.morphologyEx(binary, cv2.MORPH_CLOSE, kernel)
    tiles = []
    for y in (400, 656, 912, 1168):
        for x in (400, 656):
            g = gray[y:y+256, x:x+256]
            m = (binary[y:y+256, x:x+256] != 0).astype(np.uint8)
            tiles.append({"gray": base64.b64encode(g.tobytes()).decode("ascii"),
                          "mask": base64.b64encode(m.tobytes()).decode("ascii")})
    output.append({"id":item["id"], "tiles":tiles})
    print("VERIFIED", item["id"], blob, flush=True)
Path(sys.argv[1]).write_text(json.dumps(output, separators=(",", ":")))
print("CORPUS VERIFIED", len(output), "opencv", cv2.__version__, "numpy", np.__version__, flush=True)
