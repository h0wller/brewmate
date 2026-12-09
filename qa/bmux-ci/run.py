"""One-shot BMUX QA: exact source overlay, no deploy, no external services."""
import hashlib
import io
import json
import os
from pathlib import Path, PurePosixPath
import shutil
import subprocess
import tarfile
import tempfile

BASE = "cf0fcb2da780756944ec083b15e916dc55f515fd"
PAYLOAD = "edf28fdb7b20f515eea769f1ae5f19529a0d66b6bfff9c89641a53c5dfd5ceba"
ROOT = Path(__file__).resolve().parent
REPO = ROOT.parent.parent
EXPECTED = {
  "playwright.bmux-design.config.ts": "3f9e8390985c8906c2fda92cf3cafe73d26d6e3a4f2c231e9d8ecdaced8fd772",
  "playwright.bmux-s01.config.ts": "b10dc2de1bcbea92eddbe6de592de873b5f6942e1dccc2a4458e413db9b60d6d",
  "playwright.bmux-shell.config.ts": "3ca40a66bb0e21542e348db35086cbf965b7c82e37a63562b1c5ad964cd3a766",
  "qa/bmux-design-system.pw.ts": "9cb020675e4aff44c115ab182d93535bf375710b031dd625d2d0397c2dffbf1c",
  "qa/bmux-s01.pw.ts": "5b434cfca2931eebe6aeaf8436b4ec9d11a51dd73b66979bc3e2d770ec409dc1",
  "qa/bmux-shell.pw.ts": "de3dc57d4fb8ed55404b75bc414d3d2dcc9ce21e57c7096f611062f4aeaf3e49",
  "src/ui/fixtures/index.html": "522ebfd42791580958bd0c0b36e4ae22ae7ac6decb748b5f5e3eb428276d6a41",
  "src/ui/fixtures/main.tsx": "a0c4945a1b5c72dcd39d45863b4d69fa477caef801725eb744ea087709917131",
  "src/ui/foundation/primitives.css": "dd12250f5d100683c1aa319a6d73090974c31550e0300d11be639f3236370b54",
  "src/ui/foundation/primitives.tsx": "9f4ee26bc92a262a5321628c91d3709c10daadd012a9677eb2121d9e8e2ec53c",
  "src/ui/foundation/tokens.css": "0d6437f2f50bc13fa1a57924a861a94a4132edca86011498b643072e4254807b",
  "src/ui/shell-fixture/index.html": "ee36c4761528198149815b9b2935177b15d3f08643187c997fca213f4b72a619",
  "src/ui/shell-fixture/main.tsx": "c5ec38d22c5ddd5c27ce1503656352443779d14533abf74ffb0037b1cb30a9d3",
  "src/ui/shell/Shell.tsx": "8203d492ce27dcedcf821059ec3519037ce49630ed88b3cd9e8a30b950492d21",
  "src/ui/shell/shell.css": "7b8c72ffdab08edf9c5081f400777df08289d13650e7fb92d2ada3153a3bc64d"
}
SUPPLEMENT = {"playwright.bmux-s01.config.ts", "qa/bmux-s01.pw.ts"}

def digest(data):
    return hashlib.sha256(data).hexdigest()

def check(ok, why):
    if not ok:
        raise RuntimeError(why)

def run(argv, cwd, env, timeout=360):
    print("COMMAND", json.dumps([str(x) for x in argv]), flush=True)
    code = subprocess.run([str(x) for x in argv], cwd=cwd, env=env, timeout=timeout, check=False).returncode
    print("EXIT", code, flush=True)
    return code == 0

def manifest(folder):
    check(folder.is_dir(), "missing directory: " + str(folder))
    return {p.relative_to(folder).as_posix(): digest(p.read_bytes()) for p in sorted(folder.rglob("*")) if p.is_file()}

def report_passed(report, count, expected_file):
    try:
        stats = report["stats"]
        if stats["expected"] != count or any(stats[k] != 0 for k in ("unexpected", "flaky", "skipped")) or report.get("errors"):
            return False
        def collect(suites):
            for suite in suites:
                yield from suite.get("specs", [])
                yield from collect(suite.get("suites", []))
        specs = list(collect(report["suites"]))
        ids = [spec["id"] for spec in specs]
        if len(specs) != count or any(not isinstance(i, str) or not i.strip() for i in ids) or len(set(ids)) != count:
            return False
        allowed = {expected_file, PurePosixPath(expected_file).name}
        if any(not isinstance(spec["file"], str) or spec["file"].replace(chr(92), "/") not in allowed for spec in specs):
            return False
        if any(len(spec["tests"]) != 1 for spec in specs):
            return False
        return all(t["expectedStatus"] == "passed" and t["status"] == "expected" and len(t["results"]) == 1 and t["results"][0]["status"] == "passed" for spec in specs for t in spec["tests"])
    except (KeyError, TypeError, ValueError):
        return False

def payload():
    data = b"".join((ROOT / ("payload-%02d.bin" % i)).read_bytes() for i in range(9))
    check(digest(data) == PAYLOAD, "payload hash mismatch")
    with tarfile.open(fileobj=io.BytesIO(data), mode="r:gz") as tf:
        members = tf.getmembers()
        check(len(members) == 15 and all(m.isfile() for m in members) and {m.name for m in members} == set(EXPECTED), "overlay paths differ")
        result = {m.name: tf.extractfile(m).read() for m in members}
    check({p: digest(v) for p, v in result.items()} == EXPECTED, "overlay source hash mismatch")
    return result

def main():
    overlay = payload()
    # Preserve the exact RED payload; apply one verified fixture-only correction.
    path = "src/ui/shell-fixture/main.tsx"
    original = overlay[path].decode("utf-8")
    old = "c5ec38d22c5ddd5c27ce1503656352443779d14533abf74ffb0037b1cb30a9d3"
    new = "a2f8a597cc16a87edeadead926899095b28c60cfd76351a6151163ed9786c63f"
    check(digest(overlay[path]) == old, "unexpected original dialog fixture")
    replacements = (
        ('  const invoker = useRef<HTMLButtonElement | null>(null)\n', ''),
        ('    invoker.current = event.currentTarget\n', '    // Native modal close restores the element focused immediately before showModal.\n    event.currentTarget.focus()\n'),
        ('      <dialog ref={dialog} className="bmux-shell-dialog" aria-labelledby="bmux-brew-title"\n        onClose={() => {\n          invoker.current?.focus()\n          invoker.current = null\n        }}>', '      <dialog ref={dialog} className="bmux-shell-dialog" aria-labelledby="bmux-brew-title">'),
    )
    patched = original
    for before, after in replacements:
        check(patched.count(before) == 1, "unexpected patch target")
        patched = patched.replace(before, after)
    overlay[path] = patched.encode("utf-8")
    check(digest(overlay[path]) == new, "unexpected patched fixture hash")
    EXPECTED[path] = new
    print("FIXTURE_PATCH_SHA256", path, old, new, flush=True)
    print("EXACT_OVERLAY_SHA256", json.dumps(EXPECTED, sort_keys=True), flush=True)
    keep = ("PATH", "HOME", "LANG", "LC_ALL", "TMPDIR", "PLAYWRIGHT_BROWSERS_PATH")
    env = {k: os.environ[k] for k in keep if k in os.environ}
    env.update(CI="1", NO_COLOR="1", GIT_TERMINAL_PROMPT="0", npm_config_audit="false", npm_config_fund="false")
    head = subprocess.check_output(["git", "-C", str(REPO), "rev-parse", "HEAD"], env=env, text=True).strip()
    check(head == os.environ.get("GITHUB_SHA"), "checkout head mismatch")
    check(subprocess.check_output(["git", "-C", str(REPO), "rev-parse", BASE + "^{commit}"], env=env, text=True).strip() == BASE, "missing exact base")
    print("QA_HEAD", head, "BASE", BASE, flush=True)
    with tempfile.TemporaryDirectory(prefix="bmux-exact-qa-") as temp:
        work = Path(temp)
        baseline = work / "base"
        candidate = work / "candidate"
        baseline.mkdir()
        archive = subprocess.check_output(["git", "-C", str(REPO), "archive", "--format=tar", BASE], env=env)
        with tarfile.open(fileobj=io.BytesIO(archive), mode="r:") as tf:
            for m in tf.getmembers():
                name = PurePosixPath(m.name)
                check(not name.is_absolute() and ".." not in name.parts and (m.isdir() or m.isfile()), "unsupported base member")
                check(name.name not in {".env"} and not (name.name.startswith(".env.") and name.name not in {".env.example", ".env.sample", ".env.template"}) and name.suffix.lower() not in {".key", ".pem", ".p12", ".pfx"}, "credential file excluded")
            tf.extractall(baseline, filter="data")
        shutil.copytree(baseline, candidate)
        original = manifest(baseline)
        check(manifest(candidate) == original and not set(original).intersection(EXPECTED), "base collision")
        for name, data in overlay.items():
            if name in SUPPLEMENT:
                continue
            target = candidate / name
            target.parent.mkdir(parents=True, exist_ok=True)
            target.write_bytes(data)
        check(manifest(candidate) == {**original, **{p: h for p,h in EXPECTED.items() if p not in SUPPLEMENT}}, "unexpected overlay change")
        check(run(["node", "--version"], work, env), "node missing")
        check(run(["npm", "--version"], work, env), "npm missing")
        for folder in (baseline, candidate):
            check(run(["npm", "ci", "--no-audit", "--no-fund"], folder, env), "npm install failed")
        good = run(["npm", "run", "build"], baseline, env)
        good = run(["npm", "run", "lint"], candidate, env) and good
        good = run(["npm", "test"], candidate, env) and good
        good = run(["npm", "run", "build"], candidate, env) and good
        if (baseline / "dist").is_dir() and (candidate / "dist").is_dir():
            a,b = manifest(baseline / "dist"), manifest(candidate / "dist")
            print("BASELINE_DIST", json.dumps(a, sort_keys=True), flush=True)
            print("CANDIDATE_DIST", json.dumps(b, sort_keys=True), flush=True)
            same = bool(a) and a == b and not any("bmux" in p.lower() or p.startswith(("src/ui/", "qa/")) for p in b)
        else:
            same = False
        print("DIST_IDENTICAL", same, flush=True)
        good = same and good
        for name in SUPPLEMENT:
            target = candidate / name
            target.parent.mkdir(parents=True, exist_ok=True)
            target.write_bytes(overlay[name])
        cli = candidate / "node_modules/@playwright/test/cli.js"
        check(cli.is_file(), "locked Playwright CLI absent")
        check(run(["node", cli, "install", "--with-deps", "chromium"], candidate, env, timeout=300), "Chromium installation failed")
        results = {}
        for name,count,file in (("design",16,"qa/bmux-design-system.pw.ts"),("shell",14,"qa/bmux-shell.pw.ts"),("s01",12,"qa/bmux-s01.pw.ts")):
            report = work / (name + ".json")
            exit_ok = run(["node",cli,"test","--config","playwright.bmux-"+name+".config.ts","--reporter=list,json","--retries=0"], candidate, {**env,"PLAYWRIGHT_JSON_OUTPUT_FILE":str(report)})
            if report.is_file():
                raw = report.read_bytes()
                obj = json.loads(raw)
                valid = report_passed(obj, count, file)
                print("REPORT_SHA256", name, digest(raw), flush=True)
                print("REPORT_BEGIN",name,flush=True)
                print(json.dumps(obj, ensure_ascii=True, indent=2),flush=True)
                print("REPORT_END",name,flush=True)
                results[name] = {"expected":count,"stats":obj.get("stats"),"report_sha256":digest(raw),"valid":bool(exit_ok and valid)}
            else:
                results[name] = {"expected":count,"valid":False}
        for folder, expected in ((baseline,original),(candidate,{**original,**EXPECTED})):
            check(all((folder/p).is_file() and digest((folder/p).read_bytes()) == h for p,h in expected.items()),"tracked or overlay file modified")
        good = good and all(r["valid"] for r in results.values()) and len(results) == 3
        print("BMUX_EVIDENCE", json.dumps({"base":BASE,"head":head,"overlay_sha256":PAYLOAD,"dist_identical":same,"reports":results,"verdict":"RUNNER_PASS_PENDING_INDEPENDENT_REVIEW" if good else "HOLD"},sort_keys=True),flush=True)
        return 0 if good else 1

if __name__ == "__main__":
    raise SystemExit(main())
