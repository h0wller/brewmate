# Сторонние данные

## Каталог кофемолок

`src/grinders/catalog.generated.ts` создан скриптом `scripts/import-coffeejson-gear.mjs`
из реестра оборудования **CoffeeJSON** — <https://github.com/coffeejson-org/coffeejson>
(`registries/gear.json`, коммит `b7a4c4c`).

Лицензия данных: **CC0 1.0 Universal** (общественное достояние), атрибуция не требуется;
источник указан для прозрачности. Идентификаторы (`id`) совпадают с реестром,
чтобы рецепты можно было обменивать с другими приложениями формата CoffeeJSON.

В реестре нет шкал настроек кофемолок и перевода между ними — спецификация CoffeeJSON
сознательно такой конверсии не определяет.

## Дополнения к каталогу (не из реестра)

`src/grinders/catalog.extra.ts` — модели и псевдонимы, добавленные вручную. Это названия
серийных моделей; лицензия CC0 реестра на файл не распространяется, а их `id` в реестре
отсутствуют (при экспорте в CoffeeJSON такие модели уходят как «своя кофемолка» с названием).

## Ориентировочные шкалы кофемолок

`src/grinders/presets.ts` — таблица «уровень помола → настройка» для моделей каталога.
**Источник не установлен и значения не проверены**: таблица попала в проект из генерации ИИ,
это ориентиры, а не измерения. В интерфейсе они помечены «≈», калибровка пользователя всегда
главнее. Данные BrewMark (brewmark.io), CoffeeOS / DiFluid и Honest Coffee Guide без их
разрешения в проект не копируются: у них нет открытой лицензии.

## QR Code Generator (local cupping room prototype)
The local cupping-room prototype uses Kazuhiko Arase's MIT-licensed QR Code Generator,
also used in the separate pilot, from `src/cupping/vendor/qrcode.js`.
The accompanying `LICENSE.qrcode-generator` contains its copyright notice and license.
