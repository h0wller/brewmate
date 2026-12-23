# verify-v0 (#138)

Изолированный пилот `verify/manifest`. Не меняет production, runtime, CI, workflows или данные.
Использует только встроенные модули Node 22.

Точка отсчёта: main `1f6cd041c9def96f5dd995e23ef31d37031f74fc`,
tree `4bd72ef0f798de017a2c4cb87e6a2ff2f52d5728`.

## Запуск

```sh
node experiments/verify-v0/verify.mjs \
  --task example \
  --base 1f6cd041c9def96f5dd995e23ef31d37031f74fc \
  --expected-head 1f6cd041c9def96f5dd995e23ef31d37031f74fc \
  --expected-tree 4bd72ef0f798de017a2c4cb87e6a2ff2f52d5728 \
  --evidence %USERPROFILE%\.brewmate-verify-evidence\example \
  -- node --test experiments/verify-v0/verify.test-node.mjs
```

`--evidence` обязателен, должен быть вне репозитория и не под системным temp по умолчанию.
`--allow-untracked` разрешает запуск при untracked-файлах, записывая их число и хэш путей и доступного содержимого.
`--timeout-ms` ограничивает время команды. `--require-no-skips` делает skip-прогон exit 1;
manifest в этом случае содержит `result.blockedBySkips: true`, а `requiresReview` остаётся true.

## Исходы

| Исход | Условие | Код |
|---|---|---|
| `PASS` | exit 0, распознаны тесты, failed 0, skipped 0 | 0 |
| `PASS_WITH_SKIPS` | как PASS, но skipped > 0; всегда `requiresReview` | 0 или 1 с `--require-no-skips` |
| `COMMAND_OK` | exit 0, но число тестов не распознано | 0 |
| `UNTRACKED_CHANGED` | untracked-файлы изменились во время команды; не подтверждённый PASS | 0, `requiresReview` |
| `UNTRACKED_UNVERIFIABLE` | oversized, symbolic link или иной неподтверждённый untracked-вход; requiresReview | 2 |
| `FAIL` | exit команды ≠ 0 или failed > 0 | 1 |
| `TREE_CHANGED` | HEAD/tree или tracked-файлы изменились за время команды | 2 |
| `PREFLIGHT` | грязное дерево, неверные SHA/tree/base, плохой evidence-каталог | 2 |
| `BLOCKED` | таймаут или команда не запустилась | 3 |
| `INCOMPLETE` | сигнал не от таймаута или manifest не записан | 4 |

`COMMAND_OK` не является доказанным PASS. Skip не считается успешным тестом.

## Manifest и evidence

`stdout.log` и `stderr.log` пишутся в постоянный каталог, хэши SHA-256 попадают в
`manifest.json`. Manifest пишется последним: `manifest.json.tmp` → `fsync` → rename.
Если процесс прерван до rename, evidence остаётся без manifest и не считается успехом.

Preflight и postflight проверяют точные HEAD/tree. Untracked-файлы до запуска требуют
`--allow-untracked`; хэшируются их пути **и содержимое** (до 8 МиБ на файл). Изменение
содержимого разрешённого untracked-файла даёт `UNTRACKED_CHANGED` и `requiresReview`,
а не подтверждённый PASS. Более крупные/non-regular entries хэшируются по метаданным; символические ссылки не разыменовываются. Неподтверждённые входы дают `UNTRACKED_UNVERIFIABLE` (exit 2) и всегда требуют ревью. Это учёт, а не утверждение, что дерево не изменилось.

## Тесты

```sh
node --test experiments/verify-v0/verify.test-node.mjs
```

17 тестов (тест symlink явно пропускается, если система не разрешает создание ссылки): непарсируемый успех, PASS, skips, `--require-no-skips`, FAIL, грязное
tracked-дерево, untracked до/после, изменение содержимого разрешённого untracked-файла,
символическая ссылка/слишком большой вход, смена tree во время команды, таймаут, отсутствующая команда, запрет temp evidence,
неверный expected HEAD, атомарность manifest и хэши логов.

## A/B замер

```sh
node experiments/verify-v0/measure.mjs
```

Три задачи (`compare`, `series`, `provenance`), по 3 повтора на плечо, порядок
AB/BA/AB. A — текущий ручной handoff без хэшей и postflight, B — `verify.mjs`.

Фактический результат на Node `v22.23.4`: медианы B выше A примерно на 0,5 с
(B медленнее). **Экономии времени не доказано**: на коротких задачах manifest-пилот
медленнее. Точные значения каждого прогона и SHA измерения — в `measurements-*.json`.
Его ценность — полнота и проверяемость доказательств, не скорость.
