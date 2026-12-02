# OpenCode ↔ GitHub: настройка командной координации

## Назначение

Локальный OpenCode в клоне BrewMate использует официальный GitHub MCP Server для чтения и обновления Issues/PR. ChatGPT-координатор использует подключённый GitHub connector. Общий канал — комментарии в GitHub Issues и PR.

Это **асинхронная**, а не мгновенная синхронизация: OpenCode читает новые комментарии при следующем обращении к GitHub; ChatGPT видит ответы после чтения соответствующего Issue/PR. MCP не передаёт историю локального OpenCode в ChatGPT и не создаёт push-уведомления в открытый диалог.

## Конфигурация

В корневом `opencode.json` настроены два remote MCP server:

- `github` — официальный GitHub MCP endpoint `https://api.githubcopilot.com/mcp/`, OAuth.
- `context7` — `https://mcp.context7.com/mcp`, без OAuth; API key не задан.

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

Для GitHub ожидается статус `connected`. Если отображается `needs authentication`, повтори `opencode mcp auth github`. Если `failed`, проверь сетевой доступ, версию OpenCode и сообщение об ошибке. После изменения `opencode.json` перезапусти OpenCode, чтобы перечитать конфигурацию.

Официальные инструкции:
- [OpenCode MCP servers](https://opencode.ai/docs/mcp-servers/)
- [GitHub MCP Server](https://github.com/github/github-mcp-server)

## Fallback через GitHub CLI

Если GitHub MCP временно недоступен, OpenCode может использовать уже настроенный GitHub CLI:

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
- Не выполнять merge, production deploy, production migrations, force-push или удаление данных без отдельного явного разрешения пользователя.
- Подключение MCP не означает разрешение на любые действия: агент следует AGENTS.md и Working Agreement.
