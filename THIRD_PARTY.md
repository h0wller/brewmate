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

## Каталог оборудования и разновидностей

- `src/equipment/coffeejsonSeed.json` — снимок [реестра оборудования CoffeeJSON](https://coffeejson.org/registries/gear.json), версия `2026-12-07`. Наличие модели в реестре не означает поддержку подключения в BrewMate.
- `src/beans/coffeejsonVarietals.json` — снимок [реестра разновидностей CoffeeJSON](https://github.com/coffeejson-org/coffeejson/blob/39379ad245a05b8759e02b3a4fa2300060a94dd5/registries/varietals.json), источник зафиксирован в самом файле.

Оба реестра опубликованы под [CC0 1.0 Universal](https://github.com/coffeejson-org/coffeejson/blob/main/registries/README.md#license). Условия относятся к данным реестров, а не к товарным знакам производителей или к коду BrewMate.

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


## jsQR (локальное чтение QR на упаковке)

Декодер jsQR 1.4.0 (https://github.com/cozmo/jsQR) из принятого изолированного прототипа #455, исходный коммит
`5a0689cc44d539bd7137520b459efe03baf69e42`. Неизменённые
`src/ai/qr/vendor/jsQR.js` и `public/licenses/jsQR-LICENSE.txt` (Apache-2.0).
Фото и декодирование остаются на устройстве; ссылку открывает только пользователь.

## Локальное OCR — кандидат PaddleOCR

В этом кандидате единственный локальный движок — PP-OCRv5 Cyrillic. Источники, версии и проверяемые хэши находятся в [инструкции сборки](experiments/paddle-runtime-v2/README.md), `models-manifest.json`, `source-blobs.json` и `src/ai/paddleRuntimeManifest.json`. Сборка включает полный подготовленный `NOTICE.txt` в `/local-ocr/paddle-rd-v4/`; отдельно содержащиеся исходные веса и WASM не коммитятся. Указанные условия распространения и полнота атрибуции требуют финальной независимой проверки перед публичным выпуском.

## История локального OCR — языковые модели Tessdata (заменены в кандидате)

См. [точное происхождение двух gzip-файлов, SHA и исходную Apache-2.0 лицензию](docs/architecture/local-label-ocr.md#проверенная-идентичность-языковых-данных-25122026). Оригинальная лицензия [naptha/tessdata на 806cd9a](https://github.com/naptha/tessdata/blob/806cd9adc8c6e8abc11c782db1818c990576bebc/LICENSE) включена в `docs/licenses/tessdata/LICENSE.txt` и ранее поставлялась в PWA `/local-ocr/v7/tessdata-LICENSE.txt`. Оставшиеся вопросы о полном наборе сторонних notice и происхождении иных ассетов — #462, PENDING.
