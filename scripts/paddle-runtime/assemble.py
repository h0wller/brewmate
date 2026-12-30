"""Build worker-lite locally. No uploads, no photos or models in the repository."""
import argparse
import hashlib
import json
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
import shutil
import subprocess
import tarfile
import tempfile

ROOT = Path(__file__).resolve().parent
CACHE = ROOT / '.cache'
BUNDLE = CACHE / 'bundle'
MODELS = ['PP-OCRv5_mobile_det_onnx', 'cyrillic_PP-OCRv5_mobile_rec_onnx']
ORT = 'ort-wasm-simd-threaded'
ORT_FILES = {
    ORT+'.wasm': '4b884c203b0fa48d057be3332c65513ff85aa3c5bddd6946acc0fab7ecda001d',
    ORT+'.mjs': '30ed0b5cd1182ede931fea448afb567d4dc705ec957af09f108a2be5f770dac3',
}

def digest(path):
    return hashlib.sha256(path.read_bytes()).hexdigest()

def check(path, expected):
    if not expected or digest(path) != expected:
        raise ValueError(f'Missing pin or wrong SHA-256: {path.name}')

def acquire(item):
    name, (url, pin) = item
    path = CACHE / name
    if not path.exists():
        path.parent.mkdir(parents=True, exist_ok=True)
        with tempfile.NamedTemporaryFile(dir=path.parent) as temp:
            subprocess.run(['curl','--fail','--silent','--show-error','--retry','2',
                            'https://raw.githubusercontent.com/'+url,'-o',temp.name], check=True)
            check(Path(temp.name), pin)
            shutil.copyfile(temp.name, path)
    check(path, pin)

def manifest():
    return {p.relative_to(BUNDLE).as_posix():dict(bytes=p.stat().st_size, sha256=digest(p))
            for p in sorted(BUNDLE.rglob('*')) if p.is_file() and p.name!='manifest.json'}

def worker():
    with ThreadPoolExecutor(5) as pool:
        list(pool.map(acquire, json.loads((ROOT/'sources.json').read_text()).items()))
    subprocess.run([ROOT/'../../node_modules/.bin/vite','build'], cwd=ROOT, check=True)
    modules = ROOT/'node_modules'
    (BUNDLE/'wasm').mkdir()
    for name, pin in ORT_FILES.items():
        src = modules/'onnxruntime-web/dist'/name
        check(src,pin)
        shutil.copyfile(src,BUNDLE/'wasm'/name)
    notices = CACHE/'notices'
    texts = ['BrewMate local OCR pilot. Private evaluation only. Native notice review incomplete.',
             'PaddleOCR.js 0.4.2 worker-only integration, CPU WASM entry. No vendor source edits.',
             'ONNX Runtime 1.31.1; OpenCV 4.10.0 (@techstark/opencv-js 4.10.0-release.1).',
             'OpenCV native notices below include possible components, not proof of linkage.',
             'clipper-lib 6.4.2, Copyright Angus Johnson 2010-2017. See Boost license below.',
             'JavaScript port by Timo. Includes JSBN, Copyright (c) 2005-2009 Tom Wu. All Rights Reserved.',
             'JSBN reference notice from jsbn 1.1.0. Exact embedded revision correspondence unconfirmed.']
    for name in sorted(json.loads((ROOT/'sources.json').read_text())):
        if name.startswith('notices/'):
            texts.extend([name,(notices/Path(name).name).read_text()])
    for name in ['@techstark/opencv-js','js-yaml']:
        texts.extend([name,(modules/name/'LICENSE').read_text()])
    (BUNDLE/'NOTICE.txt').write_text('\n\n'.join(texts))
    shutil.copyfile(notices/'Paddle-LICENSE',BUNDLE/'LICENSE.txt')

def package_models(inputs, pins):
    # Only previously reviewed upstream bytes can enter either tar.
    for model in MODELS:
        for name in ['inference.onnx','inference.yml']:
            check(inputs/model/name,pins[model][name])
    (BUNDLE/'models').mkdir()
    for model in MODELS:
        with tarfile.open(BUNDLE/'models'/(model+'.tar'),'w',format=tarfile.USTAR_FORMAT) as tf:
            for name in ['inference.onnx','inference.yml']:
                p = inputs/model/name
                info = tarfile.TarInfo(name)
                info.size = p.stat().st_size
                with p.open('rb') as f:
                    tf.addfile(info,f)

if __name__=='__main__':
    parser=argparse.ArgumentParser()
    parser.add_argument('--models',type=Path)
    args=parser.parse_args()
    worker()
    locked=json.loads((ROOT/'runtime.lock.json').read_text())
    if manifest()!=locked:
        raise ValueError('Worker/notice drift. Inspect outputs before reviewing any lock update.')
    if args.models:
        package_models(args.models,json.loads((ROOT/'models.lock.json').read_text()))
        for model in MODELS:
            check(BUNDLE/"models"/(model+".tar"),json.loads((ROOT/"models.lock.json").read_text())[model]["tarSha256"])
        (BUNDLE/'manifest.json').write_text(json.dumps(manifest(),indent=2)+'\n')
    print('Full bundle' if args.models else 'Worker only (no model assets)', BUNDLE)
