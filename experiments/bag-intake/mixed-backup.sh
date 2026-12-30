#!/bin/sh
# Reuse the actual mixed comparison fixture with V4 around its existing wire.
# Run from the repository root. Leave tracked Enso files untouched.
set -eu
fixture=$(mktemp src/brewlog/bag-mixed-XXXXXX.test.ts)
trap 'unlink "$fixture"' EXIT
grep -Fq 'await readTemperatureOutcomeBackupFile(file(text))' src/brewlog/backupStrengthOutcomes.test.ts
sed -e "1i import {readBagBackupFile,wrapBagBackup} from '../bagBackup'" \
  -e "s/await readTemperatureOutcomeBackupFile(file(text))/await readBagBackupFile(file(wrapBagBackup(text,JSON.stringify([{kind:'open',bag:'one',bean:'lot',initialMg:50000}]))))/" \
  src/brewlog/backupStrengthOutcomes.test.ts > "$fixture"
node_modules/.bin/vitest run "$fixture" -t 'mixed V1–V4'
