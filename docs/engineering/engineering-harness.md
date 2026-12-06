# BrewMate Engineering Harness v1

## Запуск и владение

Работай в отдельном worktree от согласованного base SHA. Перед правками запиши `git rev-parse --show-toplevel`, `git status --short --branch --untracked-files=all`, base/HEAD, владельца ветки и список разрешённых файлов. Сохрани исходный diff и нужные незакоммиченные файлы перед экспериментом отдельно, без секретов; один исполнитель пишет в ветку, QA проверяет в своём worktree. Передача — по [протоколу](../agents/coordination-protocol.md). Открытые PR #89 и #135 не являются частью базы #138.

Используй Node 22 (не ниже 22.12) и OpenCode V2. В worktree выполни `npm ci --ignore-scripts`. Для проверки конфигурации запускай OpenCode из этого worktree с `opencode --standalone` и изолированным профилем без production-доступа. Версии инструментов, команды, коды выхода и ссылки на проверенные сырые логи передаёт QA; логи с секретами или личными данными не публикуются.

## Проверки

| Уровень | Запуск | Доказательства |
|---|---|---|
| Базовый | `npm run lint`, `npm test`, `npm run build` | Exit code и вывод каждой команды, включая предупреждения. |
| Property | `npm test -- src/sync/merge.property.test.ts` | До 100 наборов для рецептов и tombstones, стандартный seed `138`. Уже входит в `npm test`. |
| Browser | Существующие E2E из [CI](../../.github/workflows/ci.yml) по затронутым сценариям | Браузер и фактические результаты; отдельно от CI и прогона на устройстве. |
| Axe (opt-in) | `npm run test:a11y` | Полный скан двух экранов, exit code и `axe-results.json` по каждому тесту под `test-results/harness-a11y/`. |
| Ручной / устройство | По релевантному сценарию | Для PWA/BLE/доступности укажи сценарий, ОС, браузер, устройство и наблюдение. |

Для [повтора fast-check](https://v4.fast-check.dev/docs/tutorials/quick-start/read-test-reports/) подставь точные `seed` и `path` из ошибки (ниже пример Git Bash; для PowerShell задай `$env:VITE_FC_SEED` и `$env:VITE_FC_PATH` на один прогон):

```bash
VITE_FC_SEED=138 VITE_FC_PATH='0:1' npm test -- src/sync/merge.property.test.ts
```

Для axe установи Chromium один раз (`npx playwright install chromium`) и выполни `npm run test:a11y`: конфиг сам поднимает dev-сервер этого worktree на `127.0.0.1:4188` (уже запущенный переиспользуется). Сохрани JSON до запуска других Playwright-проверок, которые могут очистить общий `test-results/`.

**Исходный axe baseline**, Chromium 159.0.8154.6 на Windows, viewport 390×844, dev-сервер: оба сценария падают. Список рецептов: `landmark-one-main`, `region`. Новый рецепт: те же нарушения плюс `page-has-heading-one` и `color-contrast` (кнопка, серьёзность `serious`). Пилот сохраняет нарушения и ненулевой exit code; он не включён в существующие E2E и CI. [Автоматическая проверка](https://playwright.dev/docs/accessibility-testing) не покрывает весь ручной аудит.

## Экономия токенов

**RTK** (Rust Token Killer, `rtk-oss` 1.3.0, Apache-2.0) включён как локальный фильтр вывода, не как зависимость проекта. Бинарник лежит в `~/.local/share/brewmate-tools/rtk-1.3.0/rtk.exe`, в `PATH` не добавлен; телеметрия выключена (`rtk telemetry status` → enabled, never asked → отказ). Вызовы только явные: `rtk <команда>` для шумного вывода, `rtk bypass <команда>` когда нужен дословный вывод.

Замеры 2026-12-06 на baseline `e1be83f`, stdout+stderr вместе, сохранённые пары `*.raw.log`/`*.rtk.log`:

| Команда | Без RTK, B | С RTK, B |
|---|---|---|
| `vitest` | 516 | 248 |
| `tsc --noEmit` | 60 | 28 |
| `playwright test --list` | 641 | 42 |
| `npm test` (шум) | 929 | 872 |
| большой лог | 86042 | 160 |
| браузерный Playwright exec | 2037 | 33 |
| `gh` | 531 | 357 |
| `rg` | 60779 | 162 |
| `git log --oneline` | 23615 | 23615 |

Выигрыш есть на объёмном и шумном выводе; на коротких командах и `git log` его нет. `rtk bypass` даёт побайтно тот же результат с сохранением exit code. Для `gh` и `rg` нужен доступный `PATH` (`GitHub CLI` и ripgrep OpenCode), иначе RTK падает.

**DCP** (`@tarquinen/opencode-dcp` 3.2.2, AGPL-3.0-or-later) **не подключён**. Изолированная проверка не подтвердила загрузку плагина, а `npm ci` в лабораторном каталоге завершается ошибкой; на диске C: остаётся менее 1 GB. Не включай его в конфигурацию, пока загрузка не подтверждена `opencode plugin list` и не проверено фактическое поведение сжатия контекста. Лабораторный каталог `dcp-lab` с `dcp.json` хранится отдельно и не влияет на рабочие сессии.

## Команды и независимый вердикт

- `/harness-check` — QA собирает команды, коды выхода, результаты, diff со списком новых файлов и base/HEAD.
- `/harness-judge` — передай подготовленный пакет QA отдельному `harness-judge`; он возвращает PASS, FAIL или INSUFFICIENT EVIDENCE.
- `/harness-handoff` — собери передачу работы с указанием, кто принимает файлы и что делать дальше.

| Доступ Judge | Правило |
|---|---|
| Локальное чтение | Только перечисленные пути в [allowlist Judge](../../.opencode/agents/harness-judge.md); QA проверяет версии файлов и очищает доказательства. |
| MCP | Только метаданные PR и статус проверок по разрешённым GitHub actions, если инструменты подключены; поиск символа Graphify требует подтверждения. |
| Skills | Только `brewmate-harness-judge`, после подтверждения. |
| Остальное | Запрещено, включая shell, edit, Code Mode, дочерних агентов и внешнее чтение. |

Это разрешения OpenCode, а не песочница ОС. Правила путей не проверяют tracked status, а MCP-права ограничивают имя инструмента, не значения аргументов. Judge запрашивает пробелы у QA; выбери одобренную модель для родительской сессии, веди отдельный контекст проверки и записывай фактически использованную модель.

## Роли и материалы

Существующие агенты [architect/review](../../.opencode/agents/), команды и skills не переписаны; Harness добавляет только перечисленное ниже.

| Роль | Где | Делает |
|---|---|---|
| Исполнитель | обычная сессия в своей ветке | Единственный, кто правит файлы ветки; запускает проверки уровня «Базовый». |
| QA | отдельная сессия/worktree | Независимо повторяет проверки, собирает diff с untracked и сырые коды выхода. |
| Judge | [harness-judge](../../.opencode/agents/harness-judge.md) | Read-only вердикт по пакету QA: PASS / FAIL / INSUFFICIENT EVIDENCE. |
| Координатор | родительская сессия | Держит scope, назначает исполнителя и QA, публикует handoff в PR/Issues. |

Модель выбирается в родительской сессии и записывается в handoff вместе с фактическим запуском; Harness не фиксирует конкретную модель и не подменяет ей уже настроенные агенты. Skills `brewmate-*` в [.agents/skills](../../.agents/skills/) — тематические памятки к существующему коду (`a11y`, `ai-boundary`, `ble`, `coffee-experiments`, `coordination`, `data-integrity`, `grind-lab`, `harness-judge`, `measurement`, `property-testing`, `pwa`, `security`); общие `brewmate-task/review/supabase` оставлены как были. Команды `/harness-check`, `/harness-handoff`, `/harness-judge` только собирают и передают доказательства.

## Откат

Останови локальный сервер, сохрани пакет доказательств, затем убери нужный пилот из выделенного worktree: для property — новый Vitest-файл и dev-зависимость; для axe — отдельные тест, конфиг, npm-команду и dev-зависимость. Для уже опубликованных изменений используй согласованный revert соответствующего коммита. Обнови manifest и lockfile вместе, поправь ссылки из документации и skills и повтори базовые проверки. При откате команд/skills/Judge оставь существующие конфиги и другие worktrees в исходном состоянии.
