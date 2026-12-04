# OpenCode ↔ GitHub: настройка командной координации

## Назначение

Локальный OpenCode в клоне BrewMate использует официальный GitHub MCP Server для чтения репозитория, координации Issues/PR и проверки CI. ChatGPT-координатор использует подключённый GitHub connector. Общий канал — комментарии в GitHub Issues и PR.

Это **асинхронная**, а не мгновенная синхронизация: OpenCode читает новые комментарии при следующем обращении к GitHub; ChatGPT видит ответы после чтения соответствующего Issue/PR. MCP не передаёт историю локального OpenCode в ChatGPT и не создаёт push-уведомления в открытый диалог.

## Конфигурация

В корневом `opencode.json` настроены `default_agent: coordinator`, глобальные permission rules и два remote MCP server:

- `github` — официальный GitHub MCP endpoint `https://api.githubcopilot.com/mcp/`, OAuth.
- `context7` — `https://mcp.context7.com/mcp`, без OAuth; API key не задан.

GitHub server ограничен явным allowlist toolsets через `X-MCP-Toolsets: repos,issues,pull_requests,actions`. Это верхняя граница доступных tools, а не разрешение на их использование.
- `repos` — чтение репозитория и операции с ветками/файлами;
- `issues` — чтение и изменение Issues/comments;
- `pull_requests` — чтение, создание, обновление и review PR;
- `actions` — чтение CI и запуск workflows.

Низкоуровневый toolset `git` намеренно не включён. Он предоставляет Git Data API (blobs, trees, commits и refs), с помощью которого можно изменить исходники через GitHub API в обход локального `edit: deny`. Toolset `all` не использовать.

OpenCode remote MCP config поддерживает произвольные HTTP `headers`; GitHub MCP использует `X-MCP-Toolsets` как серверный allowlist. Сервер игнорирует неизвестные toolset names, поэтому после локального подключения проверь фактический tool catalog.

OAuth предпочтительнее PAT: отдельный токен не хранится в репозитории или shell history. OpenCode хранит OAuth credentials вне project config.

## Первичная авторизация на локальном ПК

Из корня репозитория запусти:

```bash
opencode mcp auth github
```

Заверши авторизацию GitHub в открывшемся браузере. Затем проверь состояние:

```bash
opencode mcp list
```

Для GitHub ожидается статус `connected`. Затем проверь permissions на локальном OpenCode runtime:

1. Вызови read-only GitHub action от имени `coordinator`; она должна выполняться без approval.
2. Вызови read-only GitHub action от имени `architect`, `backend`, `frontend` и `judge`; каждый вызов должен быть отклонён политикой `deny`.
3. От имени `coordinator` запроси тестовый comment/create-branch action; клиент должен показать approval request. Отклони запрос и убедись, что состояние GitHub не изменилось.
4. Попробуй неизвестное имя `github_*`; оно должно запросить approval, а не автоматически разрешиться.
5. Убедись, что low-level Git Data API tools отсутствуют.

Если отображается `needs authentication`, повтори `opencode mcp auth github`. Если `failed`, проверь сетевой доступ, версию OpenCode и сообщение об ошибке. После изменения `opencode.json` перезапусти OpenCode, чтобы перечитать конфигурацию.

Официальные инструкции:
- [OpenCode MCP servers](https://opencode.ai/docs/mcp-servers/)
- [OpenCode permissions](https://opencode.ai/docs/permissions/)
- [GitHub MCP remote toolsets](https://github.com/github/github-mcp-server/blob/main/docs/remote-server.md)
- [GitHub MCP server configuration](https://github.com/github/github-mcp-server/blob/main/docs/server-configuration.md)

## Fallback через GitHub CLI

Если GitHub MCP временно недоступен, OpenCode может использовать уже настроенный GitHub CLI, но только при выполнении требований ниже.

**Минимальная версия для GitHub CLI из agent shell на Windows/PowerShell — OpenCode `v2.2.3` или новее.** В upstream-релиз `v2.2.3` вошёл фикс shell scanner из [PR #60332](https://github.com/anomalyco/opencode/pull/60332), устраняющий обход permission check через bare `--` в PowerShell. Проверь версию именно того OpenCode runtime, который исполняет shell-команду (CLI/server или встроенный desktop runtime), а не только отдельного `opencode` в PATH.

- Если версия shell runtime ниже `v2.2.3`, не использовать `gh` из агента.
- Если версия shell runtime неизвестна, не использовать `gh` из агента.
- В этих случаях используй GitHub MCP либо попроси пользователя выполнить команду самостоятельно в отдельном терминале, вне agent shell.

На исправленной версии каждая команда shell, включая любые `gh` read/write команды, всё равно должна отдельно запрашивать approval; используй только `Allow once`, проверь `--repo` и содержимое команды. Не сохраняй approval через `Always allow` для `gh`.

```bash
gh auth status
gh issue view 86 --repo h0wller/brewmate
gh pr list --repo h0wller/brewmate --state open
```

Не выводи токен командой `gh auth token`, не вставляй его в конфигурацию и не передавай в чат/Issue/PR. Если CLI не авторизован, пользователь выполняет `gh auth login` интерактивно.

## Рабочий протокол команды

1. Координатор создаёт Issue с целью, scope, критериями, зависимостями и границами файлов.
2. Один агент оставляет claim-комментарий: роль/исполнитель, ветка, base SHA, планируемые файлы.
3. До начала работы агент проверяет открытые PR, Issues и последние комментарии на конфликт. Claim-комментарий — координационная запись, не атомарная блокировка.
4. Агент создаёт отдельную ветку и работает только в согласованной области.
5. Агент открывает Draft PR, связывает его с Issue и публикует фактические проверки.
6. ChatGPT и OpenCode обмениваются уточнениями и результатами комментариями в том же Issue/PR.
7. Завершение фиксируется handoff: статус, ветка, PR, HEAD SHA, файлы, проверки, непроверенное, риски, следующий шаг.
8. Владелец файлов освобождает их явным комментарием. При конфликте изменения останавливаются.

## Ограничения безопасности и полномочий

- Не использовать PAT в project config и не коммитить секреты.
- Выдавать GitHub OAuth только необходимые права; фактические возможности MCP ограничены разрешениями аккаунта и политиками организации.
- MCP server toolsets — только верхняя граница доступных действий. В корневом `opencode.json` глобальное правило `github_*` = `deny`; специализированные агенты `architect`, `backend`, `frontend` и `judge` также явно запрещают GitHub MCP. Они передают GitHub-операции координатору. Для новых сессий `default_agent` выбирает `coordinator`; уже существующие сессии настройка не переключает.
- Только `coordinator` получает точный allowlist read-only tools. Разрешение построено на именах текущих инструментов, а не на широких префиксах `get_*`, `list_*` или `search_*`; неизвестные GitHub actions остаются в `ask`.
- Любая запись через GitHub MCP, включая комментарии, создание веток, Issues, PR и запуск workflow, требует approval. Ресурс MCP — wildcard, поэтому политика не пытается выдавать автоматические записи только для `h0wller/brewmate`.
- Изменение файлов, low-level Git Data API write, merge/auto-merge и опасные repository mutations жёстко запрещены для coordinator agent.
- Глобальное shell permission `shell:* = ask` требует одобрения перед каждой командой оболочки, включая GitHub CLI `gh`. Это закрывает обход GitHub MCP permissions через CLI от встроенного `build` и других агентов.
- Не использовать `Always allow` для GitHub MCP mutation / workflow actions или GitHub CLI shell-команд. Одобрять GitHub CLI-команды только через `Allow once` после проверки конкретной команды и репозитория. Явный `deny` остаётся запретом.
- Подключение MCP не означает разрешение на любые действия: агент следует AGENTS.md и Working Agreement.
