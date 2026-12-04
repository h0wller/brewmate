# BrewLog Provenance v1 — контракт происхождения данных

**Статус:** архитектурные решения v1 утверждены 3 декабря 2026 года; документ является контрактом, а не утверждением о полном завершении runtime-реализации.  
**Issue:** [#96 — Define field-level provenance for BrewLog data](https://github.com/h0wller/brewmate/issues/96)  
**Базовое состояние кода:** `main` @ `984c272f2e24042df0bca4bbb17d5ba78a297482` (3 декабря 2026).  
**Зависимость:** PR #95 с защитой граммовой единицы остаётся Draft и не входит в `main`; PR #100 реализует capture evidence поверх изменений #95. Полный runtime gate остаётся открытым до физической проверки BLE-весов.

## 1. Цель и границы

Контракт должен позволять приложению и Companion отличать:

- параметры, скопированные из рецепта как план;
- значения, полученные таймером приложения;
- пользовательский выбор контекста;
- сенсорные сведения, введённые пользователем;
- значения, вычисленные приложением;
- будущие оценки/эвристики;
- показания прибора и сведения о том, как они были получены;
- старые или импортированные значения, источник которых неизвестен.

**Основное правило:** само наличие числа в `BrewLog` не доказывает, что оно измерено. Provenance описывает происхождение и метод получения значения, но само по себе не подтверждает точность, калибровку, прослеживаемость или причинность.

### Вне scope v1

- журнал всех исторических изменений и авторов редактирования;
- криптографическое подтверждение показаний прибора;
- калибровка весов и оценка погрешности;
- автоматическое восстановление provenance для старых записей;
- изменение бизнес-логики рекомендаций, формул TDS/EY или протоколов BLE;
- отдельная таблица/сервис provenance и миграция серверной БД.

## 2. Зафиксированные проектные решения

| Вопрос | Решение v1 | Основание |
|---|---|---|
| Где хранить provenance | Внутри объекта BrewLog: необязательный versioned `provenance` плюс необязательные доказательства на отдельных точках кривой | Текущая синхронизация выбирает целую запись по `id/updatedAt`; отдельный root-level список усложнил бы атомарность |
| Как связывать весовую кривую с источником | Evidence рядом с соответствующим `WeightSample`, а не один общий флаг на всю серию | Устройство/драйвер или site tare могут измениться в ходе одного brew |
| Разрешена ли частичная provenance | Да. У каждой точки своё evidence; отсутствие evidence у точки означает unknown | Не все значения из истории обязаны иметь одинаковое происхождение |
| Как трактовать старые записи | Отсутствие provenance = unknown; ничего не выводить по наличию `curve` или `finalG` | Старые данные не содержат достаточно метаданных |
| Как объединять записи | Provenance изменяется вместе с полем в одном BrewLog; merge остаётся whole-record last-write-wins по `updatedAt` | Текущая модель не делает field-level merge |
| Нужен ли аудит изменений | Нет, v1 хранит источник текущего значения, а не полную историю | Снижает сложность и не создаёт ложного впечатления event sourcing |

### Почему evidence хранится на точке

Кривая может собираться из нескольких подключений/драйверов, а site tare может измениться между точками. Series-level поля вроде одного `driverId` или одного `tareOffsetG` не могут достоверно описать все точки. Inline evidence остаётся рядом со значением при downsampling, JSON backup и передаче whole-record через sync.

Текущая реализация `recordSample` создаёт точки примерно раз в 0,5 секунды на основе последнего значения в timer ref. Это **выборки текущего состояния**, а не журнал каждого BLE-пакета. Контракт не должен представлять их как полный поток измерений.

## 3. Матрица происхождения полей

| Поле BrewLog | Текущий producer | Классификация v1 | Требуемые сведения | Редактирование / legacy |
|---|---|---|---|---|
| `title`, `method` | Значения Recipe, переданные BrewTimer в LogDraft | `recipe_snapshot` | `recipeId`, время копирования в запись; версия рецепта, если появится | При ручном изменении — новый источник user-edited; legacy без provenance = unknown |
| `doseG`, `waterG`, `tempC` | Recipe snapshot | `recipe_snapshot`, план | Никакого утверждения об измерении дозы, объёма или температуры в brew | Если пользователь позже поправит поле — provenance обновляется вместе с ним; legacy = unknown |
| `grind`, `steps` | Recipe snapshot; steps — план заваривания | `recipe_snapshot`, план | `recipeId`, время копирования; индивидуальная шкала кофемолки остаётся в самом `grind` | Не трактовать как фактическое движение кофемолки или вливание; legacy = unknown |
| `recipeId`, `trial`, `reference` | Связь с исходным Recipe / пробой | Связь или экспериментальная линия, не измерение | Существующие ID и reference metadata | Не подменять provenance; проверить ссылку отдельно |
| `beanId`, `beanRoastDate` | Значения контекста Recipe при создании LogDraft | `recipe_snapshot` | `recipeId`, время копирования | В UI выбор зерна может изменить `beanId`; такое изменение должно получить `user_selected`. Legacy = unknown |
| `beanName` | Позднее выбирается в LogView из BeanProfile | `user_selected` / snapshot label | Время выбора; связанный `beanId` | Снимок имени не доказывает идентичность содержимого пачки; legacy = unknown |
| `waterTdsBand` | Пользовательская категория, сохранённая в Recipe и копируемая в BrewLog | `user_selected` | Время выбора и, по возможности, источник выбора | Это категория/контекст пользователя, **не** измеренный TDS, GH, KH или ионный состав. Legacy = unknown |
| `durationS` | Внутренний BrewTimer: elapsed, округлённый до секунды при записи | `timer` | Время записи и clock basis `app_wall_clock` | Не внешний секундомер и не аппаратный timestamp. Legacy = unknown |
| `startedAt` | `App.addLog`: `createdAt - durationS * 1000` | `calculated` / derived | Операция и входы `createdAt`, `durationS` | Это расчётная отметка начала, а не доказанное физическое время старта; legacy = unknown |
| `curve[*].g` | Текущая выборка последнего live scale value в useBrewTimer | Instrument evidence только при наличии валидного per-sample evidence; иначе unknown | Driver ID, единица источника, device value, site tare, состояние stable, время BLE receipt | Текущий main теряет эти метаданные. PR #95 отсекает не-граммовые единицы, но пока не сохраняет evidence. Legacy points = unknown |
| `curve[*].t` | Elapsed таймера в момент добавления точки | `timer` timebase | `brew_timer_elapsed_s`; не часы прибора | Не timestamp BLE-измерения. Старые точки не имеют provenance |
| `finalG` | `finalWeight(curve)` возвращает `curve.at(-1)?.g` | `calculated`, операция `last_curve_sample` | Ссылка на последнюю точку кривой и её evidence, если оно имеется | Это последняя сохранённая точка кривой, **не отдельное измерение выхода напитка**. Если curve отсутствует, provenance не создаётся |
| `rating`, `taste`, `notes` | Поля, введённые пользователем в LogView | `user_reported` | Timestamp последней установки/редактирования | Provenance обновляется атомарно с полем; legacy = unknown |
| `createdAt` | `Date.now()` при создании BrewLog | Системная метка создания записи | Единицы ms, wall clock приложения | Не время приготовления и не доказательство точности системных часов |
| `updatedAt` | `stamp()` при правке записи; sync tie-breaker | Метаданные версии всей записи | Единицы ms, wall clock приложения | Не provenance отдельного поля и не event log |

### Семантика `finalG`

В коде `src/brewlog/curve.ts` функция `finalWeight` возвращает только последнее `g` из curve. Само расположение весов, масса сосуда, фильтра/воронки и то, что именно стояло на платформе, контрактом не подтверждаются. Поэтому нельзя автоматически называть это «масса напитка», «выход напитка» или «yield». В интерфейсе и Companion допустимо: **«последняя точка кривой»** или **«последнее сохранённое показание весов»**, если evidence действительно присутствует.

## 4. Предлагаемый TypeScript-контракт

Это проект типов для будущей реализации, не текущие типы репозитория.

```ts
export type BrewLogProvenanceFieldV1 =
  | 'title'
  | 'method'
  | 'doseG'
  | 'waterG'
  | 'tempC'
  | 'grind'
  | 'steps'
  | 'beanId'
  | 'beanName'
  | 'beanRoastDate'
  | 'waterTdsBand'
  | 'startedAt'
  | 'durationS'
  | 'finalG'
  | 'rating'
  | 'taste'
  | 'notes'

export type BrewLogFieldSourceV1 =
  | {
      kind: 'recipe_snapshot'
      capturedAtMs: number
      recipeId: string
      recipeUpdatedAtMs?: number
    }
  | {
      kind: 'timer'
      capturedAtMs: number
      clock: 'app_wall_clock'
    }
  | {
      kind: 'derived'
      calculatedAtMs: number
      operation: 'created_at_minus_duration'
      version: 1
      inputs: ['createdAt', 'durationS']
    }
  | {
      kind: 'user_selected'
      capturedAtMs: number
      context: 'brew_context' | 'bean_association'
    }
  | {
      kind: 'user_reported'
      capturedAtMs: number
    }
  | {
      kind: 'user_edited'
      capturedAtMs: number
    }
  | {
      kind: 'calculated'
      calculatedAtMs: number
      operation: 'last_curve_sample'
      version: 1
      inputs: ['curve']
    }
  | {
      kind: 'estimated'
      estimatedAtMs: number
      method: string
      version: string
      inputs: string[]
    }

export interface BrewLogProvenanceV1 {
  version: 1
  fields?: Partial<
    Record<BrewLogProvenanceFieldV1, BrewLogFieldSourceV1>
  >
}

export interface WeightSampleInstrumentEvidenceV1 {
  version: 1
  kind: 'instrument_reading'
  instrument: {
    type: 'scale'
    transport: 'web_bluetooth'
    driverId: string
    driverLabel?: string
  }
  sourceUnit: 'г'
  deviceValueG: number
  siteTareOffsetG: number
  deviceStable: boolean
  receivedAtMs: number
}

export interface WeightSample {
  t: number
  g: number
  evidence?: WeightSampleInstrumentEvidenceV1
}
```

### Инварианты sample evidence

1. Evidence разрешено добавлять только если драйверное чтение имеет конечное числовое значение и явно сообщает единицу `г`. Не конвертировать `мл`, `oz`, `lb` или неизвестные единицы.
2. `deviceValueG` — значение, сообщённое драйвером до application site tare. Оно не подтверждает, как прошивка весов обрабатывает аппаратную тару.
3. `siteTareOffsetG` — app-level смещение, применённое именно к этому sample. Ожидаемая связь: `g ≈ round1(deviceValueG - siteTareOffsetG)`, где округление соответствует текущей записи кривой до 0,1 г.
4. `deviceStable` — только флаг, сообщённый BLE-драйвером/устройством. Он не означает независимое подтверждение стабильности, точности или калибровки.
5. `receivedAtMs` — wall-clock timestamp получения последнего BLE notification, из которого взято значение. Он может повторяться у соседних timer samples, если timer повторно считывает последнее live значение.
6. `WeightSample.t` остаётся elapsed временем приложения в момент выборки кривой. Это не время получения BLE notification и не clock прибора.
7. Для полноценной временной семантики runtime должен передавать в sampling layer структуру последнего accepted reading вместе с временем получения. Сегодняшний callback `ScaleChip → onWeight(number)` теряет эту информацию.
8. Не сохранять MAC-адрес, serial number, полный BLE packet/debug log или другие устойчивые device identifiers в BrewLog. Достаточно driver id/label.
9. Отправка BLE hardware tare command не доказывает, что tare применена. Не добавлять поле `hardwareTareApplied` без проверяемого подтверждения протоколом.
10. Если site tare или driver меняется между samples, evidence каждой точки остаётся самостоятельным. При смене единицы старый tare offset не переносится.

## 5. Правила обновления provenance

v1 — это **источник текущего значения**, а не журнал событий.

1. Любое изменение значения и соответствующей provenance выполняется в одном обновлении BrewLog, после чего обновляется общий `updatedAt`.
2. Ввод/изменение `rating`, `taste`, `notes` устанавливает `user_reported` с временем этого действия.
3. Изменение связи с зерном пользователем устанавливает `user_selected` для изменённых `beanId` и `beanName`; другие поля зерна автоматически не объявляются обновлёнными.
4. Если поле очищено, его entry в `provenance.fields` удаляется одновременно с полем. Не оставлять provenance для отсутствующего значения.
5. Когда поле, первоначально скопированное из рецепта, изменяется поддерживаемым write path, его источник меняется на `user_edited`. Соседние неизменённые поля сохраняют исходный source. Текущий helper поддерживает это для recipe fields; включение новых UI-редакторов — отдельная задача.
6. Если вычисленное поле пересчитано, пересчитать и его provenance; operation/version/inputs должны соответствовать фактически применённому алгоритму.
7. Поле без записи в `provenance.fields` означает unknown. Не генерировать фиктивные entries для legacy полей.
8. Не пытаться выводить provenance по похожести значений, непустой кривой, дате, названию рецепта или наличию подключённого оборудования.
9. Не создавать full field history в v1. Для аудита изменений в будущем понадобится отдельный event/revision contract.

### Snapshot рецепта

На текущем пути LogDraft получает значения из prop `recipe` при записи чашки; отдельный immutable snapshot с timestamp загрузки рецепта в начале brew сейчас не хранится. Поэтому v1 может утверждать только, что поле скопировано из объекта Recipe, переданного при создании LogDraft. Нельзя заявлять, что это зафиксированная версия рецепта на физический момент нажатия «Старт», пока runtime явно не захватывает такую версию.

## 6. Sanitization, backup и sync

### Local storage и импорт

- `BrewLog.provenance` — необязательное поле внутри текущего BrewLog объекта.
- Отсутствующее provenance сохраняется как отсутствие; оно означает unknown.
- Известная версия 1 валидируется при local load, backup import и sync. Timestamp — конечное число в миллисекундах; обязательные строки — непустые; числовые instrument values — конечные числа; unit — ровно `г`; `deviceStable` — boolean.
- Некорректный распознанный v1 provenance block удаляется целиком, но сам BrewLog остаётся, если остальные данные записи валидны.
- Некорректным считается и источник, несовместимый с полем по матрице §3 (например, `title` с `user_reported`), а также entry для поля, текущее значение которого отсутствует или равно `null`. В обоих случаях удаляется весь известный v1 provenance block, но сам BrewLog и его значения сохраняются. Исключение: `estimated` сам описывает себя как оценку и допускается для любого известного поля.
- Некорректный sample evidence удаляется только у конкретной точки; существующие `t` и `g` не удаляются только из-за плохих метаданных. Такая точка становится source-unknown.
- Неизвестная будущая версия provenance должна сохраняться как opaque JSON без интерпретации и переписывания старым клиентом. Старый клиент не должен понижать `version` или нормализовать неизвестную версию как v1. Редактирование отслеживаемых полей такой записи блокируется с видимым предупреждением.
- Не следует автоматически мигрировать старые записи в `recipe_snapshot` или `instrument_reading`.

### Backup

Текущий backup создаётся через spread AppData и имеет `version: 1`. При additive optional field можно сохранить provenance внутри BrewLog без повышения версии backup file. Требование — доказать JSON round-trip для v1, старого backup без provenance и неизвестных дополнительных полей. Сам backup не является доказательством достоверности source metadata.

### Supabase sync

Текущие `sanitizeData`, `mergeData` и `buildPayload` работают с целой записью:
- `mergeList` выбирает локальную или удалённую BrewLog по `id` и `updatedAt`;
- `buildPayload` сохраняет неизвестные root-level поля удалённого payload;
- текущий merge не объединяет отдельные поля одной записи.

Поэтому поле и его provenance должны редактироваться атомарно внутри одного объекта. v1 **не** меняет семантику whole-record merge и не вводит отдельную таблицу.

Текущий `LogView` направляет пользовательские изменения через `updateBrewLogWithProvenance`: новое значение и его latest-value provenance обновляются в одном объекте. `sanitizeData` применяется при local load, backup import и sync; merge сохраняет целую выигравшую BrewLog, поэтому value и provenance не разделяются. Regression tests для известных v1, legacy, malformed metadata, unknown future versions, backup round-trip и whole-record merge добавлены в PR #102.

## 7. Правила для Companion и UI

| Provenance | Допустимая формулировка | Запрещённое/необоснованное утверждение |
|---|---|---|
| Нет provenance / legacy | «Источник значения не указан»; «в старой записи сохранено число …» | «Весы измерили …», «фактический выход напитка» |
| `recipe_snapshot` | «По плану рецепта: …» | «Фактически использовано …» |
| `timer` | «Длительность по таймеру приложения: …» | «Время измерено секундомером/прибором» |
| `derived` | «Расчётная отметка начала на основе времени записи и длительности таймера» | «Подтверждённое физическое время начала» |
| `instrument_reading` | «BLE-весы сообщили … г; драйвер …; флаг стабильности устройства: …» | «Калиброванное/точное измерение», если калибровка не подтверждена |
| `calculated` | «Последняя точка сохранённой кривой: … г» | «Независимо измеренный выход напитка» |
| `user_selected` | «Выбранный пользователем контекст: …» | «Анализ воды показал …» |
| `user_reported` | «По оценке/заметке пользователя …» | «Объективно установленный сенсорный факт» |
| `user_edited` | «Поле изменено пользователем: …» | Сохранение утверждения, что изменённое значение по-прежнему скопировано из исходного рецепта |
| `estimated` | «Оценка по методу … (версия …), входы …» | «Измерено …» |

Companion должен применять эти правила к каждому полю отдельно. Нельзя повышать provenance всей записи по одному полю с evidence. Например, наличие instrument evidence для curve не превращает `doseG`, `waterG`, `tempC` в измеренные значения.

Для `finalG` даже при валидном instrument evidence корректна формулировка «последняя точка кривой, сформированной по показаниям весов». Называть её выходом напитка можно только после отдельного определения физического протокола и подтверждения того, что именно взвешивается.

## 8. План тестирования и фактического подтверждения

### Типы и producer

- Recipe-derived fields получают `recipe_snapshot` с корректным `recipeId`.
- `durationS` маркируется таймером приложения, а `startedAt` — вычисляемой операцией с заданными входами.
- `waterTdsBand` остаётся user-selected context.
- Rating/taste/notes получают provenance при первом вводе и обновляют timestamp при каждом редактировании.
- Очистка поля удаляет соответствующий provenance entry.
- `finalG` получает calculated provenance только при наличии последней точки curve.

### Весовая кривая

- [x] Gram reading с конечным числом создаёт evidence с driver, source unit, device value, site tare, stability flag и BLE receive time (PR #100; unit tests).
- mL/oz/lb/unknown, NaN, Infinity и malformed values не получают gram evidence и не записываются как граммы.
- Одинаковое raw value при смене единицы не наследует старый tare offset.
- Смена драйвера или site tare отражается в следующей точке, а не ретроспективно меняет предыдущие.
- [x] Повторная timer sample из одного BLE reading может иметь повторный `receivedAtMs`, но собственный `t` (PR #100; unit test).
- [x] Downsampling переносит evidence выбранных исходных точек без перемещения метаданных (PR #100; unit test).

### Persistence / backup / sync

- [x] Legacy log без provenance остаётся без provenance после backup/restore sanitize (PR #102).
- [x] Валидная v1 provenance и per-point evidence переживают JSON backup round-trip и `sanitizeData` (PR #102).
- [x] Invalid v1 block не удаляет сам BrewLog; invalid sample evidence не удаляет валидную точку (PR #102).
- [x] Unknown future version и неизвестные дополнительные field keys не стираются старым клиентом (PR #102).
- [x] Edit одного поля сохраняет provenance остальных; unknown future version не понижается при редактировании (PR #101/#102).
- [x] Whole-record конфликт сохраняет согласованную пару value + provenance (PR #102).
- [x] Старый payload без provenance не повышает legacy data до instrument/measured (PR #101/#102).

### Companion

- [x] Поля рецепта, таймера, сенсорной оценки, вкусовой отметки, заметок и зерна описываются с учётом их собственного provenance (Draft PR #103).
- [x] BLE evidence прикрепляется только к соответствующим точкам; context содержит driver, исходное показание, site tare offset, stability flag, BLE receive time и отдельный timer `t` (Draft PR #103).
- [x] Legacy/future/unknown источники не повышаются до измерений; `finalG` не называется независимым выходом напитка (Draft PR #103).
- [x] Критические сведения о происхождении измерений располагаются до свободных заметок, которые могут быть усечены (Draft PR #103).
- CI #47066442435: все 3 jobs successful.

## 9. Implementation slices и статус

| Slice | Область | Ожидаемый результат | Зависимости / критерии остановки |
|---|---|---|---|
| 0. Gate | PR #95 и базовая единица curve | Подтверждённая фильтрация non-gram readings на main | Не писать scale instrument evidence, пока единица не защищена на capture boundary |
| 1. Тип и capture | `src/types.ts`, `src/ScaleChip.tsx`, `src/useBrewTimer.ts`, `src/bt/*`, `src/brewlog/curve.ts` | Структурированное scale reading проходит до timer sampler; новые samples хранят optional evidence | Реализация в Draft PR #100; CI зелёный. До принятия в main остаётся физическая проверка BLE и gate PR #95 |
| 2. Provenance factory/edit | `src/brewlog/*`, `src/App.tsx`, `src/LogView.tsx` | Создание, редактирование и очистка полей атомарно меняют provenance | Реализовано в Draft PR #101; CI зелёный. Дополнительные UI-редакторы полей остаются вне этого среза |
| 3. Persistence / compatibility | `src/brewlog/provenance.ts`, `src/sync/merge.ts`, `src/storage.ts`, backup code и тесты | v1 validation; legacy unknown; future version preserved | Реализовано в Draft PR #102; CI зелёный. Backup JSON round-trip, sanitize/import/local load, whole-record merge, unknown future versions проверены; DB migration не требуется |
| 4. Companion | `src/companion/context.ts` и tests | Формулировки зависят от provenance каждого поля | Реализовано в Draft PR #103; CI зелёный. Проверены unknown/legacy, per-field labels, per-point BLE evidence, `finalG` semantics и truncation |
| 5. Runtime validation | browser tests и реальный BLE девайс | Проверены timer sampling, reconnect, unit/tare transition, backup/sync/Companion flow | Desktop CI не заменяет физическую проверку весов или iOS/Android |

Эти срезы — порядок и декомпозиция, а не разрешение начать их все одновременно. Каждому implementation slice нужен отдельный file ownership/branch/PR handoff. Этот документ не резервирует исходники.

## 10. Известные ограничения и принятые решения

**Подтверждённые ограничения кода на базовом SHA:**
- `WeightSample` имеет только `t` и `g`; source metadata не хранится.
- `ScaleReading` драйвера содержит `rawG`, `stable`, `unit`; ScaleChip также знает driver id/label и site tare, но публичный callback сейчас передаёт только число.
- sampling timer использует `Date.now()` для elapsed time и создаёт точки из последнего live reading.
- `finalG` — последняя curve точка.
- LogView редактирует запись через spread и App обновляет whole-record `updatedAt`.
- merge выбирает целую запись, backup spreads AppData.

**Остаётся проверить в отдельной реализации:**
1. точное поведение при reconnect/disconnect и stale live value во время timer sampling;
2. атомарное обновление provenance для всех существующих и будущих полей редактирования;
3. downsampling и восстановление активной сессии с optional sample evidence;
4. как смешивать samples с evidence и legacy samples в одной curve;
5. фактическое сохранение неизвестной будущей версии sanitizer после всех клиентских write paths.

**Утверждённые решения v1 (3 декабря 2026 года):** (1) evidence хранится у каждой точки `WeightSample`; (2) provenance описывает только происхождение актуального значения, без полной истории изменений; (3) сохраняются оба времени — BLE `receivedAtMs` и таймерное `t`. Зафиксировано по решению пользователя в обсуждении PR #99. Реализация sample-level evidence выполняется в Draft PR #100. Вопрос `beanName`/`beanId` не расширяет текущий slice и будет уточнён при реализации provenance для полей контекста.

---

**Итог:** BrewLog v1 должен отвечать на вопрос «откуда взялось это конкретное значение и каким способом», не заявляя, что источник гарантирует точность. Старые данные остаются неизвестными; планы не становятся фактами; показание прибора не становится калиброванным измерением; последняя точка кривой не становится выходом напитка.
