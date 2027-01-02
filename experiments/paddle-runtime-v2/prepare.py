"""Fetch exactly pinned public source, model and notice bytes.

No private photos, accounts, credentials, or uploads.
"""
import hashlib
import json
from pathlib import Path
import urllib.request

ROOT = Path(__file__).resolve().parent
REV = 'e5046169b225bcdfbe25d45b4e809ff0f1a69c2c'
PREFIX = 'paddleocr-js/packages/core/src/'

def download(url, size, digest, target, git_blob=False):
    def matches(data):
        actual = (hashlib.sha1(b'blob ' + str(len(data)).encode() + b'\0' + data)
                  if git_blob else hashlib.sha256(data)).hexdigest()
        return len(data) == size and actual == digest

    if target.is_file() and target.stat().st_size == size and matches(target.read_bytes()):
        return
    with urllib.request.urlopen(url, timeout=60) as response:
        data = response.read(size + 1)
    if not matches(data):
        raise RuntimeError(f'Pinned data mismatch: {target.name}')
    target.parent.mkdir(parents=True, exist_ok=True)
    target.write_bytes(data)

for row in json.loads((ROOT / 'source-blobs.json').read_text()):
    path = row['path']
    if not path.startswith(PREFIX) or '..' in Path(path).parts:
        raise RuntimeError('Invalid source path')
    download(f'https://raw.githubusercontent.com/PaddlePaddle/PaddleOCR/{REV}/{path}',
             row['size'], row['sha'], ROOT / 'paddle-worker-src' / path[len(PREFIX):], True)

for record in json.loads((ROOT / 'models-manifest.json').read_text()):
    model = record['id']
    if model not in {'PP-OCRv5_mobile_det_onnx', 'cyrillic_PP-OCRv5_mobile_rec_onnx'}:
        continue
    for filename in ['inference.onnx', 'inference.yml']:
        expected = record['files'][filename]
        download(f'https://huggingface.co/PaddlePaddle/{model}/resolve/{record["revision"]}/{filename}',
                 expected['bytes'], expected['sha256'], ROOT / 'model-inputs' / model / filename)

for url, name, size, sha in [
    (f'https://raw.githubusercontent.com/PaddlePaddle/PaddleOCR/{REV}/LICENSE',
     'PaddleOCR-LICENSE.txt', 11376, '3840c5c0c61c294264d2dd77b8777be6ddd90121ef4e0e64abcd22edea581d6e'),
    ('https://www.boost.org/LICENSE_1_0.txt',
     'Boost-LICENSE.txt', 1338, 'c9bff75738922193e67fa726fa225535870d2aa1059f91452c411736284ad566'),
    ('https://raw.githubusercontent.com/andyperlitch/jsbn/master/LICENSE',
     'JSBN-LICENSE.txt', 1544, 'e0e396530fd1624126e9a7e0df94811e4062e03baeccb07bc33c934b0fd93a85'),
    ('https://raw.githubusercontent.com/microsoft/onnxruntime/v1.31.1/LICENSE',
     'ORT-LICENSE.txt', 1073, '2f07c72751aed99790b8a4869cf2311df85a860b22ded05fa22803587a48922c'),
    ('https://raw.githubusercontent.com/microsoft/onnxruntime/v1.31.1/ThirdPartyNotices.txt',
     'ORT-ThirdPartyNotices.txt', 338088, '143764b952fdb1a7c69ce653bfba74a7744d6a8a573bfb73e235fba356c83de3'),
]:
    download(url, size, sha, ROOT / 'notices' / name)
print('Verified source, weights and available official notice bytes.')
