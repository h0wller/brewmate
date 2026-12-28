# WebMCP — R&D пилот чтения таймера

Связан с [#255](https://github.com/h0wller/brewmate/issues/255), не заменяет локальный MCP #442/#443 и не включает голосовые команды.

## Граница

По умолчанию выключено. Для эксперимента локально: `VITE_BM_WEBMCP=1 npm run build` и `npm run preview`. В Chrome с локальным флагом WebMCP для тестирования открыть «Настройки → Остальные настройки → WebMCP · эксперимент» и явно включить чтение. Вкладка без поддерживаемого API, обычная сборка и небезопасный/встроенный контекст не показывают этот блок. Разрешение только в оперативной памяти вкладки, pagehide/перезагрузка/выключение отзывают его.

Инструмент `brewmate_timer_status` читает только уже отображаемое состояние таймера после подтверждённого доступа к текущему плану: статус, прошедшие секунды, остаток **по плану** и по шагу. Ноль по плану не означает завершение физического пролива. Неизвестные/неподтверждённые длительности не превращаются в ноль. Нет записей, названий, идентификаторов, заметок, истории, параметров зерна, Bluetooth, микрофона, сетевых вызовов или управления таймером. Браузерный помощник может обрабатывать полученные числа своим способом; это явно объясняется рядом с переключателем.

Регистрация привязана к жизненному циклу текущего экземпляра таймера, а не каждому тику. Отзыв, размонтирование, потеря доступа к текущему плану, скрытая вкладка и отменённый вызов не позволяют получить данные через сохранённый callback. Ошибка регистрации не ломает приложение; переключатель отключается. Пауза/продолжение отложены: нужны отдельные проверенные семантические действия и привязка к текущей сессии, не синтетические клики.

## Источники и совместимость

- [Chrome Imperative API](https://developer.chrome.com/docs/ai/webmcp/imperative-api) (26.11.2026), [локальный флаг и ограничения](https://developer.chrome.com/docs/ai/webmcp), [безопасность](https://developer.chrome.com/docs/ai/webmcp/secure-tools): реализован только экспериментальный `document.modelContext.registerTool` с AbortSignal. Не включаем origin trial, не добавляем полифилл или зависимость.
- [W3C Community Group draft](https://webmachinelearning.github.io/webmcp/) от 24.12.2026 уже описывает иной `window.toolManager` и вложенные naturalLanguageProperties. Это не W3C Standard; новый API не реализован без подтверждённой совместимости.
- Modern Web Guidance подтвердил, что `document.modelContext` находится в Origin Trial; специальное разрешение проекта на origin trials не включали. Эксперимент основан на актуальной документации Chrome, а не обещании стабильного API. Прод не затрагивается.

## Воспроизводимая проверка

```sh
npm test -- src/webmcp/brewStatus.test.ts
VITE_BM_WEBMCP=1 VITE_BM_RECIPE_STUDY=1 npm run build
VITE_BM_WEBMCP=1 BM_WEBMCP_NATIVE=1 npx playwright test -c playwright.webmcp.config.ts --project chromium --grep 'native Chromium'
VITE_BM_WEBMCP=1 npx playwright test -c playwright.webmcp.config.ts --project chromium --grep 'mock API: consent|unsupported API|mock API: rejected'
npm run build
BM_WEBMCP_NATIVE=1 npx playwright test -c playwright.webmcp.config.ts --project chromium --grep 'native Chromium'
npx playwright test -c playwright.webmcp.config.ts --project chromium --grep 'mock API present'
```

Запускать обычную сборку без переменных VITE_BM_WEBMCP / VITE_BM_RECIPE_STUDY. Необязательный BM_WEBMCP_TEST_EXECUTABLE позволяет указать уже установленный локальный Chromium. Не скачиваем расширение, не включаем платные API.

28.12.2026 (локальная QA-среда): Chromium 158.0.8127.0 с тестовыми флагами предоставляет настоящий document.modelContext, getTools и executeTool. Без флагов API не обнаружен. В этой версии executeTool возвращает JSON-строку; тест декодирует её перед строгой сверкой полей. Native — действительный браузерный вызов; mock — только внедрённый тестовый транспорт, не доказательство нативной поддержки. Проверки ChatGPT browser-agent, физического телефона и iOS/Android PWA не проводились; WebKit без API должен сохранить обычную работу, реальный WebKit-прогон отдельно требуется.

Результат первого локального прогона: unit 4/4; lint 0 ошибок (30 прежних предупреждений); build (включая TypeScript) ON, явный OFF и без флагов — PASS. ON: native 1/1 + mock/unsupported 4/4. Явный OFF и сборка без флагов: native 1/1 + mock 1/1 каждый. Native: 15 секунд заваривания, остаток 75 секунд по плану и 15 по шагу; после паузы вызов не меняет ни таймер, ни localStorage; неверный аргумент отклоняется, старый инструмент после ухода со страницы больше не исполняется. Mock: 320/390, отмена, скрытая вкладка, устаревший callback, pagehide/перезагрузка, отказ регистрации. Пиннованный WebKit локально отсутствует; не считаем его проверенным.
