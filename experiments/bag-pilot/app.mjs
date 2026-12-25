/**
 * UI shell for the isolated synthetic #454 bag-lab pilot.
 * Talks only to the local IndexedDB lab database; no product runtime,
 * AppData, BrewLog, sync, backup or external network calls.
 */
import * as model from './labModel'
import * as pure from './labPure'

const $ = id => document.getElementById(id)
const CHANNEL_NAME = 'bm454-pilot-lab-v1'

let view = null
const bagIds = [pure.BAG_ID, pure.SECOND_BAG_ID]
const bagFromHash = () => bagIds.includes(location.hash.slice(1)) ? location.hash.slice(1) : null
let selectedBag = bagFromHash()
let dbBusy = 0
let viewGeneration = 0
const bagName = id => id === pure.BAG_ID ? 'Пачка A' : 'Пачка B'
const openingMass = id => id === pure.BAG_ID ? pure.OPENING_MG : pure.SECOND_OPENING_MG
const freezeCount = id => id === pure.BAG_ID ? 4 : 2
const lostRequests = new Map() // operationId -> {request, result, at}
const channel = typeof BroadcastChannel === 'function' ? new BroadcastChannel(CHANNEL_NAME) : null

function setResult(id, text, kind = '') {
  const node = $(id)
  if (!node) return
  node.textContent = text
  node.className = 'result' + (kind ? ` result-${kind}` : '')
}

function setAlert(container, text, kind) {
  const p = document.createElement('p')
  p.className = `alert alert-${kind}`
  p.textContent = text
  container.append(p)
}

function el(tag, props = {}, children = []) {
  const node = document.createElement(tag)
  for (const [key, value] of Object.entries(props)) {
    if (value === undefined || value === null || value === false) continue
    if (key === 'class') node.className = value
    else if (key === 'text') node.textContent = value
    else if (key.startsWith('data-') || key === 'type' || key === 'value' || key === 'placeholder' ||
      key === 'aria-label' || key === 'disabled' || key === 'selected' || key === 'checked') {
      if (value === true) node.setAttribute(key, '')
      else node.setAttribute(key, String(value))
    } else node[key] = value
  }
  for (const child of [].concat(children)) {
    if (child === null || child === undefined) continue
    node.append(child instanceof Node ? child : document.createTextNode(String(child)))
  }
  return node
}

function timeText(ms) {
  if (!ms) return '—'
  try { return new Date(ms).toLocaleString('ru-RU', { dateStyle: 'short', timeStyle: 'short' }) } catch { return String(ms) }
}

function sourceText(portionId) {
  return portionId === null || portionId === undefined ? 'свободный остаток' : `порция ${portionId}`
}

function doseSourceText(source) {
  if (source === 'actual-dry-dose') return 'измерено'
  if (source === 'user-confirmed') return 'сообщено пользователем'
  return 'неизвестно'
}

function operationStatusText(status) {
  if (status === 'pending') return 'ожидает завершения'
  if (status === 'committed') return 'завершена'
  if (status === 'cancelled') return 'отменена'
  return 'конфликт'
}

async function broadcast() {
  try { channel?.postMessage({ at: Date.now() }) } catch { /* channel closed */ }
}

async function withDb(run) {
  dbBusy++
  $('bag-choice').disabled = true
  try { return await model.withLabDb(run) }
  finally { dbBusy--; if (!dbBusy) $('bag-choice').disabled = false }
}
function chooseBag(id) {
  if (dbBusy) { $('bag-choice').value = selectedBag ?? ''; return }
  const next = bagIds.includes(id) ? id : null
  if (next === selectedBag) return
  selectedBag = next
  history.replaceState(null, '', location.pathname + location.search + (next ? '#' + next : ''))
  viewGeneration++
  view = null
  $('bag-choice').value = next ?? ''
  for (const form of document.querySelectorAll('#bag-workspace form')) form.reset()
  $('cup-dose').disabled = false
  $('copy-text').value = ''
  $('import-file').value = ''
  for (const result of document.querySelectorAll('#bag-workspace .result')) setResult(result.id, '')
  render()
  loadView()
}

async function loadView() {
  const generation = ++viewGeneration
  const bagId = selectedBag
  if (!bagId) { view = null; render(); return null }
  const snap = await withDb(db => model.readSnapshot(db))
  if (generation !== viewGeneration || bagId !== selectedBag) return null
  view = pure.deriveView(snap, bagId)
  render()
  return view
}

function currentLocationValue(prefix) {
  return $(`${prefix}-location`)?.value ?? ''
}

function locationMg(location) {
  if (!view?.inventory) return null
  if (location === '') return view.inventory.freeMg
  const portion = view.inventory.portions.find(row => row.id === location)
  return portion ? portion.remainingMg : null
}

function renderLocationOptions(selectId, preferred = '') {
  const select = $(selectId)
  if (!select) return
  const values = ['', ...(view?.inventory?.portions ?? []).map(portion => portion.id)]
  const existing = [...select.options].map(option => option.value)
  if (existing.length === values.length && existing.every((value, index) => value === values[index])) {
    if (values.includes(preferred)) select.value = preferred
    updateLocationLabels(selectId)
    return
  }
  select.replaceChildren()
  for (const value of values) {
    select.append(el('option', { value, text: value === '' ? 'Свободный остаток' : `Порция ${value}` }))
  }
  if (values.includes(preferred)) select.value = preferred
  updateLocationLabels(selectId)
}

function updateLocationLabels(selectId) {
  const select = $(selectId)
  if (!select || !view?.inventory) return
  for (const option of select.options) {
    const mass = option.value === '' ? view.inventory.freeMg
      : view.inventory.portions.find(row => row.id === option.value)?.remainingMg ?? null
    option.textContent = `${option.value === '' ? 'Свободный остаток' : `Порция ${option.value}`} — ${pure.formatGrams(mass)}`
  }
}

function render() {
  $('bag-choice').value = selectedBag ?? ''
  $('bag-workspace').hidden = !selectedBag
  if (!selectedBag) return
  $('selected-bag-label').textContent = bagName(selectedBag)
  $('seed-btn').textContent = `Создать ${bagName(selectedBag)} · ${pure.formatGrams(openingMass(selectedBag))}`
  $('freeze-btn').textContent = `Заморозить ${freezeCount(selectedBag)} × 20 г`
  $('freeze-hint').textContent = `Сценарий: ${bagName(selectedBag)} → ${freezeCount(selectedBag)} порции по 20 г.`
  const ledger = view?.ledger ?? null
  const inventory = view?.inventory ?? null

  $('setup-section').hidden = Boolean(ledger)

  const total = inventory?.remainingMg ?? null
  $('total-remaining').textContent = ledger ? pure.formatGrams(total) : '—'
  $('total-remaining').dataset.mg = pure.mgAttribute(total)
  $('total-kind').textContent = !ledger ? 'пачка не создана'
    : view.inventoryError ? 'ошибка журнала'
      : total === null ? 'неизвестно: есть неизвестный расход (не 0)'
        : inventory.discrepancy ? 'расчёт; есть расхождение'
          : 'расчёт по журналу'

  const freeMg = inventory?.freeMg ?? null
  $('free-remaining').textContent = ledger ? pure.formatGrams(freeMg) : '—'
  $('free-remaining').dataset.mg = pure.mgAttribute(freeMg)

  const portionsTotal = ledger ? pure.portionsTotalMg(view.portions ?? []) : null
  $('portions-remaining').textContent = ledger ? pure.formatGrams(portionsTotal) : '—'
  $('portions-remaining').dataset.mg = pure.mgAttribute(portionsTotal)

  const alerts = $('alerts')
  alerts.replaceChildren()
  if (view?.inventoryError) setAlert(alerts, `Журнал не прошёл проверку: ${view.inventoryError}`, 'danger')
  if (!ledger) setAlert(alerts, 'Пачка ещё не создана. Создайте выбранную синтетическую пачку.', 'info')
  if (inventory && inventory.unknownCupCount > 0) {
    setAlert(alerts, `Есть расход с неизвестной дозой (${inventory.unknownCupCount}). Остаток неизвестен — это не 0.`, 'warn')
  }
  if (inventory?.discrepancy) {
    setAlert(alerts, 'Расхождение: остаток отрицательный. Проверьте сверку или ручную корректировку.', 'danger')
  }
  if (inventory) {
    const negativeLocations = view.portions.filter(portion => portion.remainingMg !== null && portion.remainingMg < 0)
    for (const portion of negativeLocations) {
      setAlert(alerts, `Порция ${portion.id}: отрицательный остаток ${pure.formatGrams(portion.remainingMg)}.`, 'danger')
    }
  }

  const summaryNote = $('summary-note')
  if (inventory && ledger) {
    const parts = [
      `Известный расход чашек: ${pure.formatGrams(inventory.knownCupConsumptionMg)}`,
      `ручная корректировка: ${pure.formatGrams(inventory.manualDeltaMg)}`,
      `сверок: ${inventory.reconciliationCount}`,
    ]
    summaryNote.textContent = parts.join(' · ')
  } else {
    summaryNote.textContent = 'Величины — расчёт по журналу, не измерение на весах.'
  }

  renderPortions()
  renderPending()
  renderCups()
  renderHistory()

  $('reconcile-submit').disabled = !ledger
  $('adjust-submit').disabled = !ledger
  $('cup-submit').disabled = !ledger
  $('freeze-btn').disabled = !ledger || Boolean(view?.inventoryError)
  $('export-btn').disabled = !ledger

  renderLocationOptions('cup-portion', $('cup-portion').value)
  renderLocationOptions('reconcile-location', currentLocationValue('reconcile'))
  renderLocationOptions('adjust-location', currentLocationValue('adjust'))
  if (!ledger) {
    $('cup-portion').replaceChildren(el('option', { value: '', text: 'Свободный остаток' }))
  }
}

function renderPortions() {
  const list = $('portions-list')
  const empty = $('portions-empty')
  list.replaceChildren()
  const portions = view?.portions ?? []
  empty.hidden = portions.length > 0
  for (const portion of portions) {
    const rest = portion.remainingMg
    const badgeClass = rest === null ? 'badge-warn' : rest < 0 ? 'badge-neg' : portion.thawedAtMs !== null ? 'badge-ok' : ''
    const card = el('li', { class: 'portion-card' }, [
      el('div', { class: 'portion-head' }, [
        el('strong', { text: portion.id }),
        el('span', { class: `badge ${badgeClass}`.trim(), text: portion.thawedAtMs !== null ? 'разморожена' : 'заморожена' }),
      ]),
      el('span', { class: 'portion-mass', 'data-mg': pure.mgAttribute(rest), text: pure.formatGrams(rest) }),
      el('span', { class: 'portion-meta', text: rest === null ? 'остаток неизвестен (не 0)' : (rest < 0 ? 'расхождение' : 'расчёт по журналу') }),
      el('span', { class: 'portion-meta', text: `заморожена ${timeText(portion.frozenAtMs)}` }),
      ...(portion.thawedAtMs !== null
        ? [el('span', { class: 'portion-meta', text: `разморожена ${timeText(portion.thawedAtMs)}` })]
        : []),
    ])
    list.append(card)
  }
}

function pendingList() {
  const dbPending = view?.pendingInFlight ?? []
  const rows = []
  const seen = new Set()
  for (const operation of dbPending) {
    seen.add(operation.operationId)
    rows.push({ operation, lost: null })
  }
  for (const [operationId, entry] of lostRequests) {
    if (seen.has(operationId) || entry.request.bagId !== selectedBag) continue
    rows.push({
      operation: {
        operationId, kind: 'saved-cup', status: 'pending', bagId: entry.request.bagId,
        createdAt: entry.at, payload: '', anchor: entry.request.anchor, portionId: entry.request.portionId,
        doseMg: entry.request.doseMg, doseSource: entry.request.doseSource, reason: 'response-lost',
      },
      lost: entry,
    })
  }
  return rows
}

function renderPending() {
  const section = $('pending-section')
  const list = $('pending-list')
  list.replaceChildren()
  const rows = pendingList()
  section.hidden = rows.length === 0
  for (const { operation, lost } of rows) {
    const boundary = lost?.result?.boundary
    const reason = operation.reason ?? (lost ? 'ответ потерян' : 'ожидает завершения')
    const card = el('li', { class: 'item-card pending-card', 'data-operation-id': operation.operationId }, [
      el('div', { class: 'item-head' }, [
        el('span', { class: 'item-title', text: 'Сохранение чашки: статус неизвестен' }),
        el('span', { class: 'badge badge-warn', text: reason }),
      ]),
      el('p', {
        class: 'item-meta',
        text: `${bagName(operation.bagId)} · Операция: ${operation.operationId} · ${sourceText(operation.portionId)} · доза: ${pure.formatGrams(operation.doseMg ?? null)}` +
          (operation.doseMg === null ? ' (неизвестна, не 0)' : '') +
          (boundary ? ` · сбой: ${boundary}` : ''),
      }),
      el('div', { class: 'pending-actions' }, [
        el('button', {
          class: 'btn btn-small btn-primary', type: 'button', text: 'Продолжить / проверить',
          'data-action': 'retry', 'data-operation-id': operation.operationId,
        }),
        el('button', {
          class: 'btn btn-small', type: 'button', text: 'Отменить',
          'data-action': 'cancel', 'data-operation-id': operation.operationId,
        }),
      ]),
    ])
    list.append(card)
  }
}

async function retryPending(operationId) {
  const entry = lostRequests.get(operationId)
  if (entry) {
    const request = { ...entry.request, fault: null }
    const result = await withDb(db => model.saveCup(db, request))
    handleCupResult(result, request, 'pending-result')
  } else {
    const result = await withDb(db => model.retryCupOperation(db, operationId))
    if (result.status === 'response-lost') {
      setResult('pending-result', 'Ответ снова потерян: статус неизвестен.', 'warn')
    } else {
      const text = result.status === 'committed'
        ? `Операция завершена. ${result.deducted ? 'Движение проведено' : 'Повторное списание не выполнено'}. Остаток: ${pure.formatGrams(result.remainingMg ?? null)}.`
        : `Статус: ${operationStatusText(result.status)}${result.reason ? ` (${result.reason})` : ''}.`
      setResult('pending-result', text, result.status === 'committed' ? 'ok' : 'warn')
    }
  }
  await broadcast()
  await loadView()
}

async function cancelPending(operationId) {
  setResult('pending-result', '')
  const result = await withDb(db => model.cancelCupOperation(db, operationId))
  if (result.status === 'cancelled') {
    lostRequests.delete(operationId)
    setResult('pending-result', 'Операция отменена до записи чашки: расход не проведён.', 'ok')
  } else {
    setResult('pending-result', `Отмена невозможна: ${result.reason ?? result.status}.`, 'danger')
  }
  await broadcast()
  await loadView()
}

function handleCupResult(result, request, resultId = 'cup-result') {
  if (result.status === 'response-lost') {
    lostRequests.set(result.operationId, { request, result, at: Date.now() })
    const text = `Ответ потерян (${result.boundary}). Статус чашки и расхода неизвестен — не считайте, что списание прошло или не прошло. Проверьте состояние и продолжите либо отмените.`
    setResult(resultId, text, 'warn')
    return result
  }
  if (result.status === 'committed') {
    lostRequests.delete(result.operationId)
    const text = result.deducted
      ? `Чашка сохранена. Списание проведено, остаток: ${pure.formatGrams(result.remainingMg ?? null)}.`
      : `Чашка подтверждена. Баланс не изменился (${pure.formatGrams(result.remainingMg ?? null)}).`
    setResult(resultId, text, 'ok')
  } else if (result.status === 'pending') {
    const text = result.reason === 'unknown-dose'
      ? `Доза неизвестна: остаток неизвестен (не 0). Операция ждёт подтверждения дозы.`
      : `Операция ожидает завершения (${result.reason ?? 'pending'}).`
    setResult(resultId, text, 'warn')
  } else if (result.status === 'cancelled') {
    lostRequests.delete(result.operationId)
    setResult(resultId, `Операция отменена (${result.reason ?? 'cancelled'}).`, 'warn')
  } else {
    setResult(resultId, `Конфликт: ${result.reason ?? 'conflict'}${result.message ? ` — ${result.message}` : ''}.`, 'danger')
  }
  return result
}

function renderCups() {
  const list = $('cups-list')
  const empty = $('cups-empty')
  list.replaceChildren()
  const cups = view?.cups ?? []
  const visible = cups.filter(cupView => cupView.cup.bagId === selectedBag)
  empty.hidden = visible.length > 0
  for (const cupView of visible) {
    const cup = cupView.cup
    const badges = []
    if (!cupView.accounted) badges.push(el('span', { class: 'badge badge-warn', text: 'не проведена' }))
    if (cupView.voided) badges.push(el('span', { class: 'badge badge-neg', text: 'аннулирована' }))
    if (cupView.deleted) badges.push(el('span', { class: 'badge', text: 'удалена из истории' }))
    if (cupView.effectiveDoseMg === null && !cupView.voided) {
      badges.push(el('span', { class: 'badge badge-warn', text: 'доза неизвестна' }))
    }
    if (cupView.correctionCount > 0) {
      badges.push(el('span', { class: 'badge', text: `исправлений: ${cupView.correctionCount}` }))
    }
    const card = el('li', {
      class: `item-card${cupView.deleted ? ' deleted' : ''}`,
      'data-cup-key': cup.key,
    }, [
      el('div', { class: 'item-head' }, [
        el('span', { class: 'item-title', text: `Чашка ${cup.anchor.cupId}` }),
        el('span', {}, badges),
      ]),
      el('p', {
        class: 'item-meta',
        text: `${sourceText(cup.portionId)} · ${timeText(cup.savedAt)} · доза: ${cupView.effectiveDoseMg === null ? 'неизвестно' : pure.formatGrams(cupView.effectiveDoseMg)} (${doseSourceText(cup.doseSource)})`,
      }),
      el('p', { class: 'item-meta', text: `ID события: ${cupView.eventId}` }),
    ])

    if (cupView.accounted && !cupView.voided && !cupView.deleted) {
      if (cupView.effectiveDoseMg === null) {
        const confirmForm = el('form', { class: 'inline-form', 'data-action': 'confirm' }, [
          el('div', { class: 'field' }, [
            el('label', { for: `confirm-${cup.key}`, text: 'Подтверждённая доза, г' }),
            el('input', {
              id: `confirm-${cup.key}`, type: 'text', inputmode: 'decimal', autocomplete: 'off',
              placeholder: 'например, 12', 'data-role': 'dose',
            }),
          ]),
          el('button', { class: 'btn btn-small btn-primary', type: 'submit', text: 'Подтвердить дозу' }),
        ])
        card.append(el('div', { class: 'item-actions' }, [confirmForm]))
      } else {
        const editForm = el('form', { class: 'inline-form', 'data-action': 'edit' }, [
          el('div', { class: 'field' }, [
            el('label', { for: `edit-dose-${cup.key}`, text: 'Новая доза, г' }),
            el('input', {
              id: `edit-dose-${cup.key}`, type: 'text', inputmode: 'decimal', autocomplete: 'off',
              placeholder: 'например, 15', 'data-role': 'dose',
            }),
          ]),
          el('div', { class: 'field' }, [
            el('label', { for: `edit-reason-${cup.key}`, text: 'Причина правки' }),
            el('input', {
              id: `edit-reason-${cup.key}`, type: 'text', autocomplete: 'off',
              placeholder: 'например, уточнил вес', 'data-role': 'reason',
            }),
          ]),
          el('button', { class: 'btn btn-small', type: 'submit', text: 'Исправить' }),
        ])
        const voidForm = el('form', { class: 'inline-form', 'data-action': 'void' }, [
          el('div', { class: 'field' }, [
            el('label', { for: `void-reason-${cup.key}`, text: 'Причина аннулирования' }),
            el('input', {
              id: `void-reason-${cup.key}`, type: 'text', autocomplete: 'off',
              placeholder: 'например, чашка не заваривалась', 'data-role': 'reason',
            }),
          ]),
          el('button', { class: 'btn btn-small', type: 'submit', text: 'Аннулировать' }),
        ])
        const deleteBtn = el('button', {
          class: 'btn btn-small', type: 'button', text: 'Удалить из истории',
          'data-action': 'delete-history', 'data-cup-key': cup.key,
        })
        card.append(el('div', { class: 'item-actions' }, [
          editForm,
          voidForm,
          el('div', { class: 'button-row' }, [deleteBtn]),
          el('p', { class: 'hint', text: 'Удаление из истории не аннулирует расход в журнале.' }),
        ]))
      }
    } else if (cupView.deleted) {
      card.append(el('p', { class: 'hint', text: 'Удаление из истории не аннулировало расход: движение в журнале сохранено.' }))
    }
    list.append(card)
  }
}

function describeEvent(event) {
  const parts = []
  switch (event.kind) {
    case 'saved-cup':
      parts.push(`Чашка: ${event.doseMg === null ? 'доза неизвестна (не 0)' : `доза ${pure.formatGrams(event.doseMg)}`}`, sourceText(event.portionId))
      break
    case 'correct-cup':
      parts.push(`Исправление дозы: ${pure.formatGrams(event.expectedDoseMg)} → ${pure.formatGrams(event.doseMg)}`, `причина: ${event.reason}`, `cup: ${event.cupId}`)
      break
    case 'void-cup':
      parts.push(`Аннулирование чашки`, `причина: ${event.reason}`, `cup: ${event.cupId}`)
      break
    case 'loss':
      parts.push(`Потеря: ${pure.formatGrams(event.massMg)}`, sourceText(event.portionId), `причина: ${event.reason}`)
      break
    case 'adjust':
      parts.push(`Ручная корректировка: ${event.deltaMg > 0 ? '+' : ''}${pure.formatGrams(event.deltaMg)}`, sourceText(event.portionId), `причина: ${event.reason}`)
      break
    case 'reconcile':
      parts.push(
        `Сверка: ожидалось ${pure.formatGrams(event.expectedRemainingMg)}, измерено ${pure.formatGrams(event.measuredMg)}`,
        sourceText(event.portionId), `причина: ${event.reason}`,
      )
      break
    case 'freeze':
      parts.push(`Заморозка ${event.portionId}: ${pure.formatGrams(event.massMg)}`, timeText(event.atMs))
      break
    case 'thaw':
      parts.push(`Разморозка ${event.portionId}`, timeText(event.atMs))
      break
    default:
      parts.push('Неизвестное событие')
  }
  return parts.join(' · ')
}

function renderHistory() {
  const list = $('history-list')
  const empty = $('history-empty')
  list.replaceChildren()
  const events = view?.ledger?.events ?? []
  empty.hidden = events.length > 0
  for (const event of events) {
    const li = el('li', { class: 'history-item', 'data-event-id': event.id }, [
      el('div', { class: 'event-head' }, [
        el('span', { class: 'event-kind', text: event.kind }),
        el('span', { class: 'event-time', text: event.id }),
      ]),
      el('div', { class: 'event-detail', text: describeEvent(event) }),
    ])
    list.append(li)
  }
}

async function runMutation(resultId, action, successText) {
  try {
    const result = await action()
    if (result.status === 'committed') {
      setResult(resultId, successText(result), 'ok')
    } else if (result.status === 'noop') {
      setResult(resultId, 'Изменений нет: операция уже была применена.', 'ok')
    } else if (result.status === 'imported') {
      setResult(resultId, successText(result), 'ok')
    } else {
      setResult(resultId, `Отклонено: ${result.reason ?? result.status}${result.message ? ` — ${result.message}` : ''}.`, 'danger')
    }
    await broadcast()
    await loadView()
    return result
  } catch (error) {
    setResult(resultId, `Ошибка: ${error instanceof Error ? error.message : String(error)}`, 'danger')
    return null
  }
}

function parseRequiredGrams(inputId) {
  const raw = $(inputId).value
  const mg = pure.parseGramsToMg(raw)
  if (mg === null) throw new Error('Введите массу в граммах, например 12 или 20,5')
  return mg
}

function wireUi() {
  $('bag-choice').addEventListener('change', () => chooseBag($('bag-choice').value))
  window.addEventListener('hashchange', () => {
    if (dbBusy) history.replaceState(null, '', location.pathname + location.search + (selectedBag ? '#' + selectedBag : ''))
    else chooseBag(bagFromHash())
  })
  $('seed-btn').addEventListener('click', async () => {
    const bagId = selectedBag
    if (!bagId) return
    try {
      const result = await withDb(db => model.seedBag(db, bagId, openingMass(bagId)))
      setResult('setup-result', result.status === 'seeded'
        ? `Создана синтетическая пачка ${pure.formatGrams(openingMass(bagId))}. Остаток: ${pure.formatGrams(result.remainingMg)}.`
        : `Пачка уже существует. Остаток: ${pure.formatGrams(result.remainingMg)}.`, 'ok')
      await broadcast()
      await loadView()
    } catch (error) {
      setResult('setup-result', `Ошибка: ${error instanceof Error ? error.message : String(error)}`, 'danger')
    }
  })

  $('refresh-btn').addEventListener('click', async () => {
    await loadView()
    setResult('summary-note', '')
  })

  $('freeze-btn').addEventListener('click', () => {
    const bagId = selectedBag
    if (!bagId || view?.ledger?.bagId !== bagId) return
    return runMutation('freeze-result', () =>
      withDb(db => model.freezePortions(db, { bagId, count: freezeCount(bagId), massMg: 20_000 })), result =>
      `Заморожено ${freezeCount(bagId)} порции по 20 г. Остаток: ${pure.formatGrams(result.remainingMg ?? null)}.`)
  })

  $('cup-unknown').addEventListener('change', () => {
    $('cup-dose').disabled = $('cup-unknown').checked
    if ($('cup-unknown').checked) $('cup-dose').value = ''
  })

  $('cup-form').addEventListener('submit', async event => {
    event.preventDefault()
    const bagId = selectedBag
    if (!bagId || view?.ledger?.bagId !== bagId) return
    setResult('cup-result', '')
    const portionId = $('cup-portion').value === '' ? null : $('cup-portion').value
    const unknown = $('cup-unknown').checked
    let doseMg = null
    try {
      if (!unknown) {
        doseMg = parseRequiredGrams('cup-dose')
        if (doseMg <= 0) throw new Error('Доза должна быть больше 0; для неизвестной дозы отметьте флажок')
      }
    } catch (error) {
      setResult('cup-result', error instanceof Error ? error.message : String(error), 'danger')
      return
    }
    const now = Date.now()
    const request = {
      bagId,
      anchor: { cupId: `cup-${now.toString(36)}-${Math.random().toString(36).slice(2, 7)}`, createdAt: now, startedAt: now },
      portionId,
      doseMg,
      doseSource: unknown ? 'unknown' : 'user-confirmed',
      fault: $('cup-fault').value || null,
    }
    try {
      const result = await withDb(db => model.saveCup(db, request))
      handleCupResult(result, request, 'cup-result')
      if (result.status !== 'conflict' && result.status !== 'cancelled') {
        $('cup-dose').value = ''
        $('cup-fault').value = ''
      }
      await broadcast()
      await loadView()
    } catch (error) {
      setResult('cup-result', `Ошибка: ${error instanceof Error ? error.message : String(error)}`, 'danger')
    }
  })

  $('pending-list').addEventListener('click', async event => {
    const button = event.target.closest('button[data-action]')
    if (!button) return
    const operationId = button.dataset.operationId
    if (!pendingList().some(row => row.operation.operationId === operationId && row.operation.bagId === selectedBag)) return
    if (button.dataset.action === 'retry') {
      setResult('pending-result', '')
      await retryPending(operationId)
    } else if (button.dataset.action === 'cancel') await cancelPending(operationId)
  })

  $('reconcile-form').addEventListener('submit', async event => {
    event.preventDefault()
    if (!selectedBag || view?.ledger?.bagId !== selectedBag) return
    const location = currentLocationValue('reconcile')
    let measuredMg
    try { measuredMg = parseRequiredGrams('reconcile-mass') } catch (error) {
      setResult('reconcile-result', error instanceof Error ? error.message : String(error), 'danger')
      return
    }
    if (measuredMg < 0) {
      setResult('reconcile-result', 'Измеренная масса не может быть отрицательной', 'danger')
      return
    }
    const reason = $('reconcile-reason').value.trim() || 'ручная сверка'
    const expected = locationMg(location)
    const revision = view.ledger.events.length
    await runMutation('reconcile-result', () => withDb(db => model.reconcileStock(db, {
      bagId: selectedBag, portionId: location === '' ? null : location,
      measuredMg, reason, expectedRemainingMg: expected, expectedRevision: revision,
    })), result => `Сверка записана. Остаток: ${pure.formatGrams(result.remainingMg ?? null)}.`)
    if (/записана/.test($('reconcile-result').textContent ?? '')) {
      $('reconcile-mass').value = ''
      $('reconcile-reason').value = ''
    }
  })

  $('adjust-form').addEventListener('submit', async event => {
    event.preventDefault()
    if (!selectedBag || view?.ledger?.bagId !== selectedBag) return
    const location = currentLocationValue('adjust')
    let deltaMg
    try { deltaMg = parseRequiredGrams('adjust-delta') } catch (error) {
      setResult('adjust-result', error instanceof Error ? error.message : String(error), 'danger')
      return
    }
    if (deltaMg === 0) {
      setResult('adjust-result', 'Дельта должна быть ненулевой', 'danger')
      return
    }
    const reason = $('adjust-reason').value.trim()
    if (!reason) {
      setResult('adjust-result', 'Укажите причину корректировки', 'danger')
      return
    }
    await runMutation('adjust-result', () => withDb(db => model.adjustStock(db, {
      bagId: selectedBag, portionId: location === '' ? null : location, deltaMg, reason,
    })), result => `Корректировка записана. Остаток: ${pure.formatGrams(result.remainingMg ?? null)}.`)
    if (/записана/.test($('adjust-result').textContent ?? '')) {
      $('adjust-delta').value = ''
      $('adjust-reason').value = ''
    }
  })

  $('cups-list').addEventListener('submit', async event => {
    const form = event.target.closest('form[data-action]')
    if (!form) return
    event.preventDefault()
    const card = form.closest('[data-cup-key]')
    const cupKey = card?.dataset.cupKey
    if (!cupKey || !view?.cups.some(row => row.cup.key === cupKey && row.cup.bagId === selectedBag)) return
    try {
      if (form.dataset.action === 'confirm') {
        const doseMg = pure.parseGramsToMg(form.querySelector('[data-role="dose"]').value)
        if (doseMg === null || doseMg <= 0) throw new Error('Введите подтверждённую дозу больше 0')
        const result = await withDb(db => model.confirmCupDose(db, cupKey, doseMg, 'user-confirmed'))
        if (result.status === 'committed') {
          setResult('cups-result', `Доза подтверждена. Остаток: ${pure.formatGrams(result.remainingMg ?? null)}.`, 'ok')
        } else handleCupResult(result, {}, 'cups-result')
        await broadcast()
        await loadView()
        return
      }
      if (form.dataset.action === 'edit') {
        const doseMg = pure.parseGramsToMg(form.querySelector('[data-role="dose"]').value)
        if (doseMg === null || doseMg <= 0) throw new Error('Введите новую дозу больше 0')
        const reason = form.querySelector('[data-role="reason"]').value.trim() || 'исправление'
        const cupView = view.cups.find(row => row.cup.key === cupKey)
        const result = await withDb(db => model.editCupDose(db, {
          cupKey, doseMg, reason, expectedDoseMg: cupView?.effectiveDoseMg ?? null,
        }))
        if (result.status === 'committed') {
          setResult('cups-result', `Доза исправлена. Остаток: ${pure.formatGrams(result.remainingMg ?? null)}.`, 'ok')
        } else {
          setResult('cups-result', `Отклонено: ${result.reason}${result.message ? ` — ${result.message}` : ''}`, 'danger')
        }
      } else if (form.dataset.action === 'void') {
        const reason = form.querySelector('[data-role="reason"]').value.trim() || 'аннулирование'
        const cupView = view.cups.find(row => row.cup.key === cupKey)
        const result = await withDb(db => model.voidCup(db, {
          cupKey, reason, expectedDoseMg: cupView?.effectiveDoseMg ?? null,
        }))
        if (result.status === 'committed') {
          setResult('cups-result', `Чашка аннулирована. Остаток: ${pure.formatGrams(result.remainingMg ?? null)}.`, 'ok')
        } else {
          setResult('cups-result', `Отклонено: ${result.reason}${result.message ? ` — ${result.message}` : ''}`, 'danger')
        }
      }
      await broadcast()
      await loadView()
    } catch (error) {
      setResult('cups-result', `Ошибка: ${error instanceof Error ? error.message : String(error)}`, 'danger')
    }
  })

  $('cups-list').addEventListener('click', async event => {
    const button = event.target.closest('button[data-action="delete-history"]')
    if (!button) return
    const cupKey = button.dataset.cupKey
    if (!view?.cups.some(row => row.cup.key === cupKey && row.cup.bagId === selectedBag)) return
    const result = await withDb(db => model.deleteCupHistory(db, cupKey))
    if (result.status === 'committed') {
      setResult('cups-result', 'Чашка удалена из истории. Движение по журналу сохранено.', 'ok')
    } else {
      setResult('cups-result', `Отклонено: ${result.reason}${result.message ? ` — ${result.message}` : ''}`, 'danger')
    }
    await broadcast()
    await loadView()
  })

  $('export-btn').addEventListener('click', async () => {
    const bagId = selectedBag
    if (!bagId || view?.ledger?.bagId !== bagId) return
    try {
      const result = await withDb(db => model.exportCopy(db, Date.now(), bagId))
      if (result.status === 'ok') {
        $('copy-text').value = result.json
        setResult('import-result', 'Копия подготовлена. Импорт не переупорядочивает расходящуюся историю.', 'ok')
      } else {
        setResult('import-result', `Экспорт заблокирован: ${result.reason}${result.message ? ` — ${result.message}` : ''}`, 'warn')
      }
    } catch (error) {
      setResult('import-result', `Ошибка: ${error instanceof Error ? error.message : String(error)}`, 'danger')
    }
  })

  async function runImport(raw, bagId = selectedBag) {
    if (!bagId || bagId !== selectedBag) return
    const result = await withDb(db => model.importCopy(db, raw, bagId))
    if (result.status === 'imported') {
      setResult('import-result', `Импортировано: событий ${result.addedEvents}, чашек ${result.addedCups}. Остаток: ${pure.formatGrams(result.remainingMg ?? null)}.`, 'ok')
    } else if (result.status === 'noop') {
      setResult('import-result', 'Импорт ничего не изменил: копия уже применена.', 'ok')
    } else {
      setResult('import-result', `Импорт отклонён (${result.reason}): ${result.message}. Локальные данные сохранены.`, 'danger')
    }
    await broadcast()
    await loadView()
  }

  $('import-text-btn').addEventListener('click', async () => {
    await runImport($('copy-text').value)
  })

  $('import-file').addEventListener('change', async event => {
    const bagId = selectedBag
    const file = event.target.files?.[0]
    if (!file) return
    try {
      const text = await file.text()
      await runImport(text, bagId)
    } catch (error) {
      setResult('import-result', `Ошибка чтения файла: ${error instanceof Error ? error.message : String(error)}`, 'danger')
    }
  })

  $('reset-btn').addEventListener('click', async () => {
    try {
      await model.deleteLabDb()
      lostRequests.clear()
      setResult('reset-result', 'Синтетическая база пилота удалена.', 'ok')
      await broadcast()
      await loadView()
    } catch (error) {
      setResult('reset-result', `Ошибка: ${error instanceof Error ? error.message : String(error)}`, 'danger')
    }
  })
}

function wireEnvironment() {
  const netPill = $('net-pill')
  const swPill = $('sw-pill')
  const setNet = () => {
    netPill.textContent = navigator.onLine ? 'сеть: онлайн' : 'сеть: офлайн'
    netPill.className = `pill ${navigator.onLine ? 'pill-ok' : 'pill-warn'}`
  }
  setNet()
  window.addEventListener('online', () => { setNet(); loadView() })
  window.addEventListener('offline', () => setNet())

  const setSw = () => {
    const active = Boolean(navigator.serviceWorker?.controller)
    swPill.textContent = active ? 'кэш: офлайн-оболочка активна' : 'кэш: не активен'
    swPill.className = `pill ${active ? 'pill-ok' : 'pill-muted'}`
  }
  setSw()
  if ('serviceWorker' in navigator) {
    navigator.serviceWorker.addEventListener('controllerchange', setSw)
    navigator.serviceWorker.register('/sw.mjs', { scope: '/' }).then(() => navigator.serviceWorker.ready)
      .then(setSw).catch(error => {
        swPill.textContent = 'кэш: ошибка регистрации'
        swPill.title = String(error)
      })
  }

  if (channel) {
    channel.addEventListener('message', () => { loadView() })
  }
  window.addEventListener('focus', () => { loadView() })
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') loadView()
  })
  window.addEventListener('storage', () => { loadView() })
}

window.lab = {
  ...model,
  ...pure,
  async snapshot() { return withDb(db => model.readSnapshot(db)) },
  async view() { return selectedBag ? withDb(db => model.readView(db, selectedBag)) : null },
  refresh: loadView,
  lost: () => [...lostRequests.entries()].map(([operationId, entry]) => ({ operationId, ...entry })),
}
document.documentElement.dataset.labReady = 'true'

wireUi()
wireEnvironment()
render()
loadView().catch(error => {
  setResult('summary-note', `Не удалось открыть синтетическую базу: ${error instanceof Error ? error.message : String(error)}`, 'danger')
})
