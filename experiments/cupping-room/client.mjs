import qrcode from './vendor/qrcode.mjs'
import { affectiveScore, CVA_DEFECTS, CVA_SECTIONS } from '/src/cupping/cva.ts'
import { blankRoomCard, completeRoomCards, MAX_NOTES_LENGTH, readRoomCards } from './affective.mjs'

const byId = id => document.getElementById(id)
const status = message => { byId('status').textContent = message }
const id = location.hash.slice(1)
const storageKey = id && 'bm-cupping-prototype:' + id
const keyForDraft = () => [...crypto.getRandomValues(new Uint8Array(16))]
  .map(byte => byte.toString(16).padStart(2, '0')).join('')

async function call(path, { method = 'GET', key, data } = {}) {
  const headers = {}
  if (key) headers['x-cup-key'] = key
  if (data) headers['content-type'] = 'application/json'
  const response = await fetch(path, { method, headers, ...(data ? { body: JSON.stringify(data) } : {}) })
  const json = await response.json()
  if (!response.ok) throw Object.assign(new Error(json.error), { status: response.status })
  return json
}
function showInvite(canvas, roomId, origin) {
  const invite = new URL('/', origin)
  invite.hash = roomId
  const code = qrcode(0, 'M')
  code.addData(invite.href, 'Byte')
  code.make()
  const size = code.getModuleCount()
  const quiet = 4
  const scale = 8
  canvas.width = canvas.height = (size + quiet * 2) * scale
  const context = canvas.getContext('2d')
  if (!context) throw new Error('Не удалось показать QR-код.')
  context.fillStyle = '#fff'
  context.fillRect(0, 0, canvas.width, canvas.height)
  context.fillStyle = '#000'
  for (let row = 0; row < size; row++) {
    for (let col = 0; col < size; col++) {
      if (code.isDark(row, col)) context.fillRect((col + quiet) * scale, (row + quiet) * scale, scale, scale)
    }
  }
}

function keep(record) {
  localStorage.setItem(storageKey, JSON.stringify(record))
}
function msg(error) { return error instanceof TypeError ? 'Нет связи с комнатой.' : error.message }

const create = byId('create')
if (!id || id === 'host') {
  create.hidden = false
  async function createRoom(event) {
    event?.preventDefault()
    const submit = create.querySelector('button')
    if (submit.disabled) return
    submit.disabled = true
    try {
      const room = await call('/rooms', { method: 'POST' })
      localStorage.setItem('bm-cupping-prototype:' + room.id, JSON.stringify({ host: room.host }))
      history.replaceState(null, '', '/#' + room.id)
      location.reload()
    } catch (error) { status(msg(error)); submit.disabled = false }
  }
  create.addEventListener('submit', createRoom)
  if (id === 'host') {
    // Drop the one-time launch intent before posting; refresh never opens another room.
    history.replaceState(null, '', '/')
    createRoom()
  }
} else if (!/^[a-f0-9]{32}$/.test(id)) {
  status('Неверная ссылка на комнату.')
} else {
  try {
    let saved = JSON.parse(localStorage.getItem(storageKey) ?? 'null')
    if (!saved) { saved = { key: keyForDraft() }; keep(saved) }
    const key = saved.host ?? saved.key
    const base = '/rooms/' + id
    const scoreForm = byId('score')
    let cards = []
    let inviteReady = false
    const cuppingForm = byId('create-cupping')
    let refreshTask
    let waitingTimer
    let waitingRetries = 0
    function pollWaiting() {
      waitingTimer = setTimeout(async () => {
        try { await refreshRoom() }
        catch (error) {
          status(msg(error))
          if ((error instanceof TypeError || error.status >= 500) && ++waitingRetries <= 3) pollWaiting()
        }
      }, 2000)
    }
    const outputScore = card => affectiveScore(card)?.toLocaleString('ru-RU', {
      minimumFractionDigits: 2, maximumFractionDigits: 2,
    })
    function prepareScores(lots) {
      if (saved.cards !== undefined) cards = readRoomCards(saved.cards, lots)
      else cards = lots.map(blankRoomCard)
      cards.forEach(card => {
        const fieldset = document.createElement('fieldset')
        const legend = document.createElement('legend')
        legend.textContent = 'Образец ' + card.name
        fieldset.append(legend)
        const qualityFields = [...CVA_SECTIONS, 'Общее впечатление']
        const ratingFields = document.createElement('div')
        ratingFields.className = 'scale'
        const field = (text, control) => {
          const label = document.createElement('label')
          label.append(text + ' ', control)
          return label
        }
        const selectOptions = (options, selected) => {
          const select = document.createElement('select')
          for (const [value, text] of options) {
            const option = document.createElement('option')
            option.value = value
            option.textContent = text
            select.append(option)
          }
          select.value = selected ?? ''
          return select
        }
        const output = document.createElement('p')
        output.setAttribute('aria-live', 'polite')
        const redraw = () => {
          defectField.hidden = !card.defective.some(Boolean)
          const score = outputScore(card)
          output.textContent = score === undefined
            ? 'Итог пока не рассчитан. Заполните все оценки и отметьте проверку чашек. При дефекте укажите его тип и неоднородность, кроме одинакового дефекта всех чашек.'
            : 'Итог SCA-104: ' + score
          byId('send').disabled = cards.some(record => affectiveScore(record) === null)
        }
        const persist = () => {
          redraw()
          try { keep({ ...saved, cards }) }
          catch { status('Черновик не сохранился на устройстве.') }
        }
        qualityFields.forEach((section, i) => {
          const select = selectOptions([['', 'Не указано'], ...[1, 2, 3, 4, 5, 6, 7, 8, 9].map(n => [n, n])], card.quality[i])
          select.addEventListener('change', () => { card.quality[i] = select.value ? Number(select.value) : null; persist() })
          ratingFields.append(field('Качество: ' + section, select))
        })
        fieldset.append(ratingFields)
        const check = (text, checked, onChange) => {
          const input = document.createElement('input')
          input.type = 'checkbox'
          input.checked = checked
          input.addEventListener('change', () => onChange(input.checked))
          return field(text, input)
        }
        const confirmation = check('Я проверил все пять чашек', card.reviewed, value => { card.reviewed = value; persist() })
        const resetReview = () => {
          card.reviewed = false
          confirmation.querySelector('input').checked = false
          persist()
        }
        const cups = document.createElement('fieldset')
        const cupsLegend = document.createElement('legend')
        cupsLegend.textContent = 'Проверка пяти чашек'
        cups.append(cupsLegend)
        card.uneven.forEach((uneven, i) => {
          const cup = document.createElement('fieldset')
          const cupLegend = document.createElement('legend')
          cupLegend.textContent = 'Чашка ' + (i + 1)
          cup.append(cupLegend,
            check('Неоднородная', uneven, flag => { card.uneven[i] = flag; resetReview() }),
            check('С дефектом', card.defective[i], flag => { card.defective[i] = flag; resetReview() }))
          cups.append(cup)
        })
        const defect = selectOptions([['', 'Не указан'], ...Object.entries(CVA_DEFECTS)], card.defect)
        defect.addEventListener('change', () => { card.defect = defect.value; resetReview() })
        const defectField = field('Тип дефекта', defect)
        cups.append(defectField, confirmation)
        const notes = document.createElement('textarea')
        notes.maxLength = MAX_NOTES_LENGTH
        notes.value = card.affectiveNotes
        notes.addEventListener('input', () => { card.affectiveNotes = notes.value; persist() })
        fieldset.append(cups, field('Заметки к качеству', notes), output)
        byId('fields').append(fieldset)
        redraw()
      })
    }

    async function refresh() {
      const room = await call(base, { key })
      byId('room').hidden = false
      const waiting = room.lots === null
      byId('lots').textContent = waiting ? '' : 'Образцы: ' + room.lots.join(', ')
      if (saved.host) {
        byId('host').hidden = false
        if (!inviteReady) {
          showInvite(byId('invite'), id, room.inviteOrigin ?? location.origin)
          inviteReady = true
        }
        cuppingForm.hidden = !waiting
        byId('received').hidden = waiting
        byId('reveal').hidden = waiting
        byId('received').textContent = 'Отправлено карточек: ' + room.received
        byId('reveal').disabled = waiting || room.revealed || room.received < 2
      } else {
        scoreForm.hidden = waiting || room.submitted || room.revealed
        if (!scoreForm.hidden && !cards.length) prepareScores(room.lots)
      }
      const table = byId('results')
      if (room.results) {
        table.tHead.replaceChildren()
        table.tBodies[0].replaceChildren()
        const head = table.tHead.insertRow()
        for (const label of ['Карточка', ...room.lots]) {
          const th = document.createElement('th')
          th.scope = 'col'
          th.textContent = label
          head.append(th)
        }
        room.results.forEach((card, index) => {
          const row = table.tBodies[0].insertRow()
          row.insertCell().textContent = String(index + 1)
          for (const probe of card) {
            const cell = row.insertCell()
            const total = document.createElement('strong')
            total.textContent = outputScore(probe) ?? 'Не рассчитано'
            cell.append(total)
            if (probe.affectiveNotes) {
              const notes = document.createElement('p')
              notes.textContent = probe.affectiveNotes
              cell.append(notes)
            }
            const details = document.createElement('details')
            const summary = document.createElement('summary')
            summary.textContent = 'Поля карточки'
            const ratings = document.createElement('ul')
            for (const [index, label] of [...CVA_SECTIONS, 'Общее впечатление'].entries()) {
              const item = document.createElement('li')
              item.textContent = label + ': ' + probe.quality[index]
              ratings.append(item)
            }
            const marked = document.createElement('ul')
            probe.uneven.forEach((uneven, index) => {
              const item = document.createElement('li')
              const flags = [uneven && 'неоднородная', probe.defective[index] && 'с дефектом'].filter(Boolean)
              item.textContent = 'Чашка ' + (index + 1) + ': ' + (flags.join(', ') || 'без отметок')
              marked.append(item)
            })
            details.append(summary, ratings, marked)
            if (probe.defective.some(Boolean)) {
              const defect = document.createElement('p')
              defect.textContent = 'Тип дефекта: ' + CVA_DEFECTS[probe.defect]
              details.append(defect)
            }
            cell.append(details)
          }
        })
        table.hidden = false
      }
      status(waiting ? (saved.host ? 'Комната открыта. Создайте каппинг, когда будете готовы.' : 'Вы в комнате. Ждём, пока ведущий создаст каппинг.')
        : room.revealed ? 'Приём завершён.' : room.submitted ? 'Оценки приняты.' : 'Каппинг открыт.')
      waitingRetries = 0
      if (waiting && !saved.host) pollWaiting()
    }
    function refreshRoom() {
      if (refreshTask) return refreshTask
      clearTimeout(waitingTimer)
      refreshTask = refresh().finally(() => { refreshTask = undefined })
      return refreshTask
    }
    byId('refresh').addEventListener('click', () => refreshRoom().catch(error => status(msg(error))))
    cuppingForm.addEventListener('submit', async event => {
      event.preventDefault()
      const submit = cuppingForm.querySelector('button')
      submit.disabled = true
      try {
        await call(base + '/create-cupping', { method: 'POST', key, data: { count: byId('count').valueAsNumber } })
        await refreshRoom()
      } catch (error) { status(msg(error)) }
      finally { submit.disabled = false }
    })
    byId('reveal').addEventListener('click', async () => {
      byId('reveal').disabled = true
      try { await call(base + '/reveal', { method: 'POST', key }); await refreshRoom() }
      catch (error) { status(msg(error)); byId('reveal').disabled = false }
    })
    scoreForm.addEventListener('submit', async event => {
      event.preventDefault()
      byId('send').disabled = true
      try {
        const submitted = completeRoomCards(cards, cards.map(card => card.id))
        saved = { ...saved, cards: submitted }
        keep(saved)
        await call(base + '/submit', { method: 'POST', key, data: { cards: submitted } })
        scoreForm.hidden = true
        status('Оценки приняты.')
      } catch (error) { status(msg(error) + ' Можно повторить отправку.'); byId('send').disabled = false }
    })
    refreshRoom().catch(error => status(msg(error)))
  } catch {
    status('Эта версия требует локальное хранилище для черновика и ключа.')
  }
}
