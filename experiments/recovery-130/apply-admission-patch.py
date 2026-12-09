#!/usr/bin/env python3
"""Apply only the proposed admission guard to pinned disposable checkout."""
from pathlib import Path
import subprocess
import sys

root = Path(sys.argv[1])
assert subprocess.check_output(["git", "-C", str(root), "rev-parse", "HEAD"], text=True).strip() == "3569702de02a53c09a97cbf8011045ab0d55fbe4"
target = root / "src/backup.ts"
assert subprocess.check_output(["git", "hash-object", str(target)], text=True).strip() == "b90f2f1ffee616033368875db55a008c35f6011d"
source = target.read_text(encoding="utf-8")
old = "  const raw: unknown = JSON.parse(text)\n  if (wouldDiscardOpaqueCurveEvidence(raw)) {"
new = """  const raw: unknown = JSON.parse(text)
  if (raw !== null && typeof raw === 'object' && Object.hasOwn(raw, 'rawExtractionRecordsRecovery')) {
    throw new Error(
      'Файл содержит необработанные измерения экстракции. Обычный импорт не может восстановить их. ' +
      'Импорт остановлен до сохранения данных. Сохраните исходный файл для восстановления.',
    )
  }
  if (wouldDiscardOpaqueCurveEvidence(raw)) {"""
assert source.count(old) == 1
target.write_text(source.replace(old, new), encoding="utf-8")
subprocess.run(["git", "-C", str(root), "diff", "--check"], check=True)
changed = subprocess.check_output(["git", "-C", str(root), "diff", "--name-only"], text=True).splitlines()
assert sorted(changed) == ["src/SyncSettings.tsx", "src/backup.ts", "src/sync/applyLocal.ts"]
subprocess.run(["git", "-C", str(root), "diff", "--", "src/backup.ts"], check=True)
