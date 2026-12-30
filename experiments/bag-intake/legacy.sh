#!/bin/sh
set -eu
fixture=$(mktemp src/brewlog/bag-legacy-XXXXXX.test.ts)
wire=$(mktemp)
trap 'unlink "$fixture"; unlink "$wire"' EXIT
cp src/brewlog/backupStrengthOutcomes.test.ts "$fixture"
cat >> "$fixture" <<'END'
it('prepare bag legacy inputs',async()=>{
  const text=wrapOutcomeBackupJson(legacy(),section([await known('bitter'),await known('astringent'),await strength()]))
  const fs=await import('node:fs')
  fs.writeFileSync(process.env.BAG_WIRE!,JSON.stringify([JSON.parse(legacy()),JSON.parse(text)]))
})
END
BAG_WIRE="$wire" node_modules/.bin/vitest run "$fixture" -t 'prepare bag legacy inputs'
node experiments/bag-intake/legacy.mjs "$wire"
