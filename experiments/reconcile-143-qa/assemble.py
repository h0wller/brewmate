#!/usr/bin/env python3
"""Assemble a disposable test tree. Never change a product ref or create a merge."""
from pathlib import Path
import hashlib
import shutil
import subprocess

root = Path.cwd().resolve()
candidate = root / "candidate"
prior = root / "prior-reconciliation"
recovery = root / "recovery"
expected = {
    candidate: "3569702de02a53c09a97cbf8011045ab0d55fbe4",
    prior: "4b1be09844d8881d8b1f5083f3e44c7a57dae27a",
    recovery: "8ce680d9a5490ffe248de41870dd614adc17caeb",
}
def git(repo, *args):
    return subprocess.check_output(["git", "-C", str(repo), *args], text=True).strip()
def blob(path):
    return subprocess.check_output(["git", "hash-object", str(path)], text=True).strip()
def tree(repo):
    rows = git(repo, "ls-tree", "-r", "HEAD").splitlines()
    return {row.split("\t", 1)[1]: row.split("\t", 1)[0] for row in rows}
for repo, sha in expected.items():
    assert git(repo, "rev-parse", "HEAD") == sha, repo
    assert git(repo, "status", "--porcelain") == "", repo
    print("PINNED", repo.name, sha, flush=True)

# Earlier reconciliation kept the product candidate runtime and adapted
# four #227 outcome regressions. Verify its complete tree delta, not merely a patch title.
old_tree, reconciled_tree = tree(candidate), tree(prior)
lifecycle = "e2e/brew-lifecycle.pw.ts"
assert {p for p in old_tree.keys() | reconciled_tree.keys() if old_tree.get(p) != reconciled_tree.get(p)} == {lifecycle}
assert git(prior, "rev-parse", "HEAD^{tree}") == "b212e40f384ee8b9d75e5e0a87d8c0c2ade34a43"

# Run both previously tested patch scripts verbatim on the clean pinned checkout.
# They check exact original product blobs before editing and enforce expected file scope.
for patch in ["apply-witness-patch.py", "apply-admission-patch.py"]:
    path = recovery / "experiments/recovery-130" / patch
    print("PATCH", patch, blob(path), flush=True)
    subprocess.run(["python3", str(path), str(candidate)], check=True)

# Main has moved by exactly these nine paths since the accepted prior reconciliation.
# Verify both old and new blob identities; no blind copy of a divergent file.
overlay = {
    "src/ai/prompt.test.ts": ("50533369de3f00ba7d04c2c3d052c7f42c96451c", "65313059c5d1efa4b979b66c75daf5c0aa0d02fa"),
    "src/ai/prompt.ts": ("1694174371972214e33e3c6955aaeeaf88427e01", "2796ec5f14325d2cbc3852e772e6d1581d807d6e"),
    "src/beans/dialIn.test.ts": ("78b96beed253585ecb7902dc7814694196ae07a7", "a20e80f0499c9d010745f27cb6c46049be7d1cff"),
    "src/beans/dialIn.ts": ("764edf247661ddbc11363d610d5b179915198895", "021bfa8c9680c41d57c7bee5d0f4895d97275075"),
    "src/brewlog/provenance.ts": ("5a16797d6e2f69fb2f1f56338fd6a3c3ea69d130", "8bc6ceab9028f59f9041658f271f326ec2707a83"),
    "src/grind/store.test.ts": ("e51595d46d162d3e51458ce57e26cf8c090cf080", "18ea620863405bbe373015c6e54a7e81f8be71a8"),
    "src/grind/store.ts": ("e5d3e2b899e4d278462509e18d09f4b7daf131f4", "9e0ac0f68e517332f84352df1642808f4c4a6b80"),
    "src/grind/target.ts": ("abd742776db18407c7fcd379feee918f72b655af", "9c9bc4f34671c7dfda47dab9cbb10072183c6c99"),
    "src/types.ts": ("975457af9338d42c1a25ddf1c9f50bb039dcd570", "8c36554af74c19ed4f9d7e0af41f96a68ad3fdfe"),
}
for p, (before, after) in overlay.items():
    assert blob(candidate / p) == before
    assert blob(prior / p) == before
    assert blob(root / p) == after
    shutil.copyfile(root / p, candidate / p)
    assert blob(candidate / p) == after
    print("OVERLAY", p, before, after, flush=True)
shutil.copyfile(prior / lifecycle, candidate / lifecycle)
assert blob(candidate / lifecycle) == blob(prior / lifecycle)
paths = sorted(set(overlay) | {lifecycle, "src/backup.ts", "src/SyncSettings.tsx", "src/sync/applyLocal.ts"})
assert set(git(candidate, "diff", "--name-only").splitlines()) == set(paths)
subprocess.run(["git", "-C", str(candidate), "diff", "--check"], check=True)
# Index and tree in this temporary checkout only; no commit, merge or push.
subprocess.run(["git", "-C", str(candidate), "add", "--", *paths], check=True)
product_tree = git(candidate, "write-tree")
print("COMPOSED_PRODUCT_TREE", product_tree, flush=True)
for p in paths:
    print("COMPOSED_BLOB", p, blob(candidate / p), flush=True)

# Preserve accepted tests verbatim. Do not run the old characterization
# that intentionally expects the incomplete import to succeed.
for source, dest in [
    ("witness.test.ts", "src/sync/recovery130Witness.test.ts"),
    ("admission.test.ts", "src/recovery130Admission.test.ts"),
    ("roundtrip.pw.ts", "qa/recovery-130-roundtrip.pw.ts"),
    ("playwright.config.ts", "playwright.recovery-130.config.ts"),
]:
    src = recovery / "experiments/recovery-130" / source
    dst = candidate / dest
    assert not dst.exists()
    shutil.copyfile(src, dst)
    assert blob(dst) == blob(src)
    print("TEST", dest, hashlib.sha256(dst.read_bytes()).hexdigest(), flush=True)
print("ASSEMBLY_COMPLETE", product_tree, flush=True)
