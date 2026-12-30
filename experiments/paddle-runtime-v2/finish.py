"""Pack a completed local runtime build and require the checked-in asset pin."""
import hashlib
import io
import json
from pathlib import Path
import shutil
import tarfile

ROOT = Path(__file__).resolve().parent
DIST = ROOT / 'dist-app'
MODELS = DIST / 'models'
MODELS.mkdir(parents=True, exist_ok=True)
for record in json.loads((ROOT / 'models-manifest.json').read_text()):
    model = record['id']
    if model not in {'PP-OCRv5_mobile_det_onnx', 'cyrillic_PP-OCRv5_mobile_rec_onnx'}:
        continue
    with tarfile.open(MODELS / f'{model}.tar', 'w', format=tarfile.USTAR_FORMAT) as archive:
        for name in ['inference.onnx', 'inference.yml']:
            data = (ROOT / 'model-inputs' / model / name).read_bytes()
            expected = record['files'][name]
            if len(data) != expected['bytes'] or hashlib.sha256(data).hexdigest() != expected['sha256']:
                raise RuntimeError('Model bytes changed')
            info = tarfile.TarInfo(name)
            info.size, info.mtime, info.mode = len(data), 0, 0o644
            archive.addfile(info, io.BytesIO(data))
wasm = DIST / 'wasm'
wasm.mkdir(exist_ok=True)
for ext in ('mjs', 'wasm'):
    name = f'ort-wasm-simd-threaded.{ext}'
    shutil.copyfile(ROOT / 'node_modules/onnxruntime-web/dist' / name, wasm / name)

# Preserve upstream notice texts and both Clipper/JSBN source attributions.
# This is not legal clearance for publication; remaining review is separate.
shutil.copyfile(ROOT / 'node_modules/@techstark/opencv-js/LICENSE', ROOT / 'notices/OpenCV-LICENSE.txt')
header = ('BrewMate local Paddle candidate — not a distribution clearance. Runtime: PaddleOCR.js 0.4.2 (source e5046169b225bcdfbe25d45b4e809ff0f1a69c2c), ONNX Runtime Web 1.31.1, OpenCV.js 4.10.0-release.1, Clipper 6.4.2, js-yaml 4.3.3. Model card pinned Apache-2.0: PP-OCRv5_mobile_det_onnx e6f4fa85f00e168c862bc462aebca69eef9b3d3d; cyrillic_PP-OCRv5_mobile_rec_onnx 2cef88145434beb8afa9dd82d77d799eb1ad7b29. Model bytes verified. Final distribution review remains a separate gate; no weights committed to Git.')
notice = bytearray((header + '\n\n').encode())
for path in ['notices/PaddleOCR-LICENSE.txt', 'notices/OpenCV-LICENSE.txt', 'notices/Boost-LICENSE.txt', 'notices/JSBN-LICENSE.txt', 'notices/ORT-LICENSE.txt', 'notices/ORT-ThirdPartyNotices.txt', 'node_modules/js-yaml/LICENSE', 'node_modules/argparse/LICENSE', 'node_modules/flatbuffers/LICENSE', 'node_modules/long/LICENSE', 'node_modules/platform/LICENSE', 'node_modules/protobufjs/LICENSE']:
    p = Path(path)
    notice += f'\n---- {p.parent.name}/{p.name} ----\n'.encode() + (ROOT / p).read_bytes() + b'\n'
clipper = (ROOT / 'node_modules/clipper-lib/clipper.js').read_bytes().splitlines(keepends=True)
notice += b'\n---- clipper-lib and bundled JSBN source attribution ----\n' + b''.join(clipper[:65])
notice += b'\n' + b''.join(clipper[850:854])
(DIST / 'NOTICE.txt').write_bytes(notice)
actual = {p.relative_to(DIST).as_posix(): {'bytes': p.stat().st_size, 'sha256': hashlib.sha256(p.read_bytes()).hexdigest()} for p in sorted(DIST.rglob('*')) if p.is_file() and p.name != 'manifest.json'}
expected = json.loads((ROOT.parents[1] / 'src/ai/paddleRuntimeManifest.json').read_text())
if actual != expected:
    raise RuntimeError('Generated assets differ from checked-in pin. Do not silently update it.')
(DIST / 'manifest.json').write_text(json.dumps(actual, indent=2) + '\n')
print(f'Pinned local pilot assets verified: {sum(item["bytes"] for item in actual.values())} bytes.')
