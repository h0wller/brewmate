#!/usr/bin/env python3
"""Experimental fix, applied only to the pinned disposable CI checkout."""
from pathlib import Path
import subprocess
import sys

root = Path(sys.argv[1])
expected = "3569702de02a53c09a97cbf8011045ab0d55fbe4"
assert subprocess.check_output(["git", "-C", str(root), "rev-parse", "HEAD"], text=True).strip() == expected
assert not subprocess.check_output(["git", "-C", str(root), "status", "--porcelain", "--untracked-files=no"], text=True).strip()
def edit(path, blob, replacements):
    target = root / path
    assert subprocess.check_output(["git", "hash-object", str(target)], text=True).strip() == blob, path
    source = target.read_text(encoding="utf-8")
    for old, new in replacements:
        assert source.count(old) == 1, (path, old)
        source = source.replace(old, new)
    target.write_text(source, encoding="utf-8")
edit("src/sync/applyLocal.ts", "f77bd01d84a076d8c640f66c52d4e8305c1d6229", [
    ("export function applyLocalData(d: AppData, restored?: GrinderProfile): string[] {",
     """// Import callers pass original parent witnesses only after mergeLocalBackup
// validates the incoming backup under the same journal mutation lock.
export function applyLocalData(d: AppData, restored?: GrinderProfile, importedParents: readonly AppData['logs'][number][] = []): string[] {"""),
    ("pruneStoredExtractionRecords(current.logs, d.logs)",
     "pruneStoredExtractionRecords(current.logs, [...d.logs, ...importedParents])"),
])
edit("src/SyncSettings.tsx", "09ab62ea92e19c7aa0e0ded59a4511431ea14ac3", [
    ("const failed = applyLocalData(dataToApply, restored ?? undefined)",
     "const failed = applyLocalData(dataToApply, restored ?? undefined, incoming.logs)"),
])
changed = subprocess.check_output(["git", "-C", str(root), "diff", "--name-only"], text=True).splitlines()
assert sorted(changed) == ["src/SyncSettings.tsx", "src/sync/applyLocal.ts"]
subprocess.run(["git", "-C", str(root), "diff", "--check"], check=True)
subprocess.run(["git", "-C", str(root), "diff", "--", *changed], check=True)
