import { useEffect, useRef, useState } from 'react'
import { RoomStageTimer } from './RoomStageTimer'
import { RoomCvaBallot, type RoomCvaDraft } from './RoomCvaBallot'
import { activeHostedRoom, fetchRoom, hasRoomSession, roomCommand, roomCredential, roomAvailability, type LobbyView } from './roomClient'
import { roomInvite } from './roomInvite'
import { downloadText } from '../download'
import { roomLotCardCount, roomResultsCoverage, roomResultsText } from './roomResultsText'
import { affectiveScore, blankCva, readCva } from './cva'
import qr from './vendor/qrcode.js'


function InviteCode({ invite }: {invite:string}) {
  const code = qr(0,'M')
  code.addData(invite,'Byte')
  code.make()
  const size = code.getModuleCount()
  const squares: string[] = []
  for (let row=0; row<size; row++) for (let col=0; col<size; col++)
    if (code.isDark(row,col)) squares.push(`M${col+4} ${row+4}h1v1h-1z`)
  return <svg width="220" height="220" viewBox={`0 0 ${size+8} ${size+8}`} role="img"
    aria-label="QR-код для входа в комнату" shapeRendering="crispEdges">
    <rect width="100%" height="100%" fill="white" />
    <path d={squares.join('')} fill="black" />
  </svg>
}

function readDraft(id:string, lots:string[], descriptive:boolean) {
  const blank = lots.map((name,index) => ({...blankCva(),id:String(index+1),name}))
  const raw = localStorage.getItem('bm-room-draft:' + id)
  const existing = readCva(raw)
  if (existing.length !== blank.length || existing.some((c,i) => c.id !== blank[i].id || c.name !== blank[i].name)) return blank
  if (!descriptive) return existing
  return existing.map(card => {
    const reviewed:unknown = (card as RoomCvaDraft).tagGroupsReviewed
    return {...card, tagGroupsReviewed:card.tags.map((tags,i) => tags.length > 0 || (Array.isArray(reviewed) && reviewed[i] === true))}
  })
}

// Only the third pass opens final submission. Earlier dry/wet marks can
// be corrected separately on that pass if the group moved ahead.
const stageFields = [
  {indices:[0],showReview:false}, {indices:[1],showReview:false},
  {indices:[1],showReview:false}, undefined,
  {indices:[2,3,4,5,6],showReview:false},
  {indices:[2,3,4,5,6],showReview:false},
  {indices:[2,3,4,5,6,7],showReview:true},
] as const

const resultNumber = (value:number) => value.toLocaleString('ru-RU',{maximumFractionDigits:2})

function largestDifferences<T>(items:readonly T[], difference:(item:T)=>number) {
  const max = Math.max(0,...items.map(difference))
  return max > 0 ? items.filter(item => difference(item) === max) : []
}

function DescriptiveDiscussion({lot}:{lot:NonNullable<LobbyView['descriptiveResults']>[number]}) {
  if (lot.count < 2) return <p>Для сравнения нужно хотя бы две карточки.</p>
  const compared = lot.intensity.filter(item => item.count >= 2 && item.range)
  if (!compared.length) return null
  const topics = largestDifferences(compared, item => item.range ? item.range.max-item.range.min : 0)
  return topics.length ? <div>
    <h4>Что обсудить</h4>
    <p>Здесь оценки интенсивности разошлись сильнее всего (шкала 0–15):</p>
    <ul>{topics.map(item => item.range && <li key={item.section}>
      {item.section}: от {item.range.min} до {item.range.max} · ответов {item.count}
    </li>)}</ul>
  </div> : <p>В присланных карточках оценки интенсивности совпали.</p>
}

function AffectiveDiscussion({results}:{results:NonNullable<LobbyView['results']>}) {
  const compared = results.filter(result => result.count >= 2 && result.spread !== null)
  if (!compared.length) return <p>Для сравнения нужно хотя бы две карточки на лот.</p>
  const topics = largestDifferences(compared, item => item.spread ?? 0)
  return topics.length ? <div>
    <h3>Что обсудить</h3>
    <p>По этим лотам итоговые оценки разошлись сильнее всего:</p>
    <ul>{topics.map(item => item.spread !== null && <li key={item.name}>
      {item.name}: разница в баллах: {resultNumber(item.spread)} · ответов {item.count}
    </li>)}</ul>
  </div> : <p>На лотах с двумя или более карточками итоговые оценки совпали.</p>
}

function RoomResultsParticipation({view}:{view:LobbyView}) {
  const coverage = roomResultsCoverage(view)
  if (view.revealed !== true) return null
  return <>
    {coverage && <p>В итогах {coverage.included} из {coverage.joined} карточек.
      {coverage.included < coverage.joined && ' Неотправленные карточки не учитываются.'}</p>}
    {view.progress && <details>
      <summary>Карточки участников</summary>
      <ul>{view.progress.people.map(person => {
        const quality = view.participantResults?.find(item => item.number === person.number)
        return <li key={person.number}>Участник {person.number}: {person.submitted ? 'в итогах' : 'не вошёл в итоги'}
          {person.submitted && quality?.mean != null ? ` · среднее ${resultNumber(quality.mean)}` : ''}
        </li>
      })}</ul>
    </details>}
  </>
}

function RoomResultsShare({view}:{view:LobbyView}) {
  const [status,setStatus] = useState('')
  const report = roomResultsText(view)
  if (report === null) return null

  async function copy(text:string) {
    try {
      await navigator.clipboard.writeText(text)
      setStatus('Итоги скопированы.')
    } catch {
      setStatus('Не удалось скопировать. Скачайте итоги как текстовый файл.')
    }
  }

  return <div>
    <div role="group" aria-label="Поделиться итогами" style={{display:'flex',flexWrap:'wrap',gap:8}}>
      <button type="button" className="btn" onClick={() => void copy(report)}>Скопировать итоги</button>
      <button type="button" className="btn secondary" onClick={() => downloadText(
        'brewmate-cupping-results.txt',report,'text/plain;charset=utf-8'
      )}>Скачать итоги</button>
    </div>
    <p className="small">Только итоги по лотам, без отдельных карточек участников.</p>
    <div className="small" role="status">{status}</div>
  </div>
}

export function RoomLobbyView({id,onBack,canJoin}:{id:string;onBack:()=>void;canJoin?:boolean}) {
  const [snapshot,setSnapshot] = useState<{view: LobbyView; receivedAt: number}>()
  const view = snapshot?.view
  const hasResults = Boolean(view?.results || view?.descriptiveResults)
  const closed = Boolean(view?.revealed || hasResults)
  const [openPanel,setPanel] = useState<'stages'|'results'>()
  const [earlier,setEarlier] = useState<0|2>()
  const stage = view?.clock?.stageIndex
  const readiness = view?.stageReadiness
  const waitingForParticipants = readiness?.ready !== undefined && readiness.ready !== view?.target
  const canSubmit = view?.canSubmit ?? (stage === undefined)
  const reviewAffective = view?.method === 'sca-104-2024' && stage === 6 && canSubmit
  const correction = view?.method === 'sca-103-2024' && canSubmit && stage !== undefined ? earlier : undefined
  const fields = stage === undefined ? undefined : stageFields[correction ?? stage]
  const affectiveFields = reviewAffective ? {indices:[0,1,2,3,4,5,6,7],showReview:true} : fields
  const hasFields = stage === undefined || fields !== undefined
  const showResults = hasResults && openPanel !== 'stages'
  const acceptSnapshot = (value: LobbyView) => setSnapshot({ view:value, receivedAt:performance.now() })
  const [notice,setNotice] = useState('')
  const [connectionNotice,setConnectionNotice] = useState('')
  const [busy,setBusy] = useState(false)
  const [draft,setDraft] = useState<RoomCvaDraft[]>()
  const [selectedLot,setSelectedLot] = useState<string>()
  const selectedLotKey = 'bm-room-selected-lot:' + id
  const working = useRef(false)
  const generation = useRef(0)
  const invite = roomInvite(location.origin,id)

  useEffect(() => {
    let stopped = false
    const controller = new AbortController()
    let next: ReturnType<typeof setTimeout>
    const poll = async () => {
      const revision = generation.current
      if (!working.current && document.visibilityState === 'visible') {
        try {
          const key = roomCredential(id).key
          const snapshot = await fetchRoom(id,key,AbortSignal.any([controller.signal,AbortSignal.timeout(4500)]))
          if (!stopped && revision === generation.current) {
            acceptSnapshot(snapshot)
            setConnectionNotice('')
            if (snapshot.revealed || snapshot.results || snapshot.descriptiveResults) return
          }
        } catch (error) {
          if (!stopped && revision === generation.current) setConnectionNotice(error instanceof Error && !(error instanceof TypeError) ? error.message : 'Нет связи с комнатой. Подключитесь к интернету, комната откроется автоматически.')
        }
      }
      if (!stopped) next = setTimeout(() => void poll(),document.visibilityState === 'visible' ? 3500 : 8000)
    }
    void poll()
    return () => { stopped = true; controller.abort(); clearTimeout(next) }
  },[id])

  const startDraft = (current: LobbyView) => {
    try { setDraft(readDraft(id,current.lots,current.method === 'sca-103-2024')) }
    catch { setNotice('Не удалось прочитать черновик. Существующие данные не изменены.'); return }
    try { setSelectedLot(sessionStorage.getItem(selectedLotKey) ?? undefined) }
    catch { setSelectedLot(undefined) }
  }

  function selectLot(lotId:string) {
    setSelectedLot(lotId)
    try { sessionStorage.setItem(selectedLotKey,lotId) } catch { /* The lot still opens if storage is unavailable. */ }
  }

  async function act(action: 'join'|'join-host'|'start'|'advance'|'pause'|'resume'|'submit'|'reveal'|'ready', partialConfirmed = false, expectedParticipants?:number, expectedReady?:number) {
    if (working.current) return
    working.current = true
    generation.current++
    setBusy(true)
    setNotice('')
    try {
      acceptSnapshot(await roomCommand(id,roomCredential(id).key,action,action === 'submit' ? draft : undefined,view?.clock?.stageIndex,partialConfirmed,view?.method,expectedParticipants,expectedReady))
      setConnectionNotice('')
      if (action === 'reveal') setPanel('results')
    }
    catch (error) { setNotice(error instanceof Error ? error.message : 'Нет связи с комнатой.') }
    finally { working.current = false; setBusy(false) }
  }

  function update(lotId:string,patch:Partial<RoomCvaDraft>) {
    if (!draft || working.current || readiness?.ownReady) return
    const next = draft.map(card => card.id === lotId ? {...card,...patch} : card)
    try { localStorage.setItem('bm-room-draft:' + id,JSON.stringify(next)); setDraft(next) }
    catch { setNotice('Не удалось сохранить черновик. Предыдущий вариант не изменён.') }
  }

  return <section>
    <button className="back" onClick={onBack}>← Каппинг</button>
    <h1>Комната каппинга</h1>
    <p className="small">{view?.method === 'sca-103-2024' ? 'Описание чашки · SCA‑103' : 'Оценка качества · SCA‑104'}</p>
    {!view && !connectionNotice && <p>Открываем комнату…</p>}
    {view && <>
      <p>Дегустаторы: {view.joined} из {view.target}</p>
      <ol aria-label="Лоты комнаты">{view.lots.map(name => <li key={name}>{name}</li>)}</ol>
      {view.progress && view.phase === 'waiting' && <>
        {view.joinedAsParticipant ? <p>Вы учтены как дегустатор.</p> :
          <button type="button" className="chip" disabled={busy || view.joined >= view.target}
            onClick={() => void act('join-host')}>Я тоже оцениваю кофе</button>}
        <InviteCode invite={invite} />
        <p><a href={invite}>Ссылка для участника</a></p>
        {view.method === 'sca-103-2024' && <p className="small">Если участник не может войти, обновите BrewMate на его устройстве.</p>}
        <button type="button" className="btn" disabled={busy || view.joined < 2} onClick={() => {
          if (view.joined === view.target) { void act('start'); return }
          if (window.confirm(`Начать с теми, кто уже в комнате (${view.joined} из ${view.target})? После старта подключиться нельзя.`))
            void act('start',false,view.joined)
        }}>Начать каппинг</button>
      </>}
      {!view.progress && !view.joinedAsParticipant && view.phase === 'waiting' && (canJoin === true
        ? <button type="button" className="btn" disabled={busy} onClick={() => void act('join')}>Войти участником</button>
        : canJoin === false && <p>Совместный режим пока недоступен.</p>)}
      {!view.progress && view.joinedAsParticipant && view.phase === 'waiting' && <p>Вы в комнате. Ожидаем ведущего.</p>}
      {hasResults && <div role="group" aria-label="Экран комнаты">
        <button type="button" className={'chip' + (!showResults ? ' on' : '')} aria-pressed={!showResults}
          onClick={() => setPanel('stages')}>К этапам</button>
        <button type="button" className={'chip' + (showResults ? ' on' : '')} aria-pressed={showResults}
          onClick={() => setPanel('results')}>Результаты</button>
      </div>}
      {view.clock && !showResults && <section aria-label="Общий таймер">
        {closed && <p>Каппинг завершён. Оценки больше не меняются.</p>}
        {closed && !hasResults && view.joinedAsParticipant && <p>Ваша карточка не была отправлена до завершения.</p>}
        <h2>{view.clock.current.label}</h2>
        <RoomStageTimer clock={view.clock} receivedAt={snapshot!.receivedAt} stopped={closed}
          canControl={Boolean(view.progress)} busy={busy} nextBlocked={waitingForParticipants} onAdvance={() => void act('advance')}
          onPause={() => void act(view.clock?.paused ? 'resume' : 'pause')} />
        {view.clock.current.hint && <p>{view.clock.current.hint}</p>}
        {view.clock.next && !closed && <p>Далее: {view.clock.next.label}</p>}
        {closed && stage !== undefined && <details>
          <summary>Пройденные этапы</summary>
          <ol>{['Сухой аромат','Заливка и аромат настоя','Разрушение корки и снятие остатков','Остывание',
            'Дегустация · первый проход','Дегустация · второй проход','Дегустация · третий проход'].slice(0,stage+1)
            .map(label => <li key={label}>{label}</li>)}</ol>
        </details>}
      </section>}
      {readiness?.people && !closed && <section aria-label="Готовность участников">
        <p role="status">Готовы к следующему проходу: {readiness.ready} из {view.target}</p>
        <ul>{readiness.people.map(person => <li key={person.number}>Участник {person.number}: {person.ready ? 'готов' : 'ещё оценивает'}</li>)}</ul>
        {waitingForParticipants && <button type="button" className="btn secondary" disabled={busy || Boolean(view.clock?.paused)}
          onClick={() => {
            if (window.confirm(`Продолжить без готовности всех участников? Готовы ${readiness.ready} из ${view.target}.`))
              void act('advance',true,undefined,readiness.ready)
          }}>Продолжить без всех</button>}
      </section>}
      {view.progress && view.phase === 'running' && !closed && !readiness && <>
        <p>Финальные карточки: {view.progress.submitted} из {view.target}</p>
        <ul>{view.progress.people.map(person => <li key={person.number}>Участник {person.number}: {person.submitted ? 'отправил' : 'ещё не отправил'}</li>)}</ul>
        <button type="button" className="btn" disabled={busy || view.progress.submitted !== view.target} onClick={() => void act('reveal')}>Открыть результаты</button>
        {view.progress.submitted >= (view.method === 'sca-104-2024' ? 1 : 2) && view.progress.submitted < view.target &&
          <button type="button" className="btn secondary" disabled={busy} onClick={() => {
            const warning = view.progress?.submitted === 1
              ? ' В итогах каждого лота будет оценка одного дегустатора, без сравнения.' : ''
            if (window.confirm('Завершить комнату без оставшихся карточек? После раскрытия дослать оценки нельзя.' + warning))
              void act('reveal',true)
          }}>Завершить без оставшихся оценок</button>}
      </>}
      {view.joinedAsParticipant && !closed && !view.submitted && (stage === 1 || stage === 2) &&
        <p className="small">Оцените аромат после заливки и уточните при разрушении корки. Это одна оценка настоя.</p>}
      {view.joinedAsParticipant && view.phase === 'running' && !showResults && !draft && (hasFields || view.submitted) &&
        <button type="button" className="btn" onClick={() => startDraft(view)}>Открыть мою карточку</button>}
      {view.joinedAsParticipant && view.phase === 'running' && !showResults && !view.submitted && !closed && !hasFields &&
        <p>На этом этапе ничего заполнять не нужно. Черновик сохранён, если вы уже внесли оценки.</p>}
      {view.joinedAsParticipant && view.phase === 'running' && !showResults && draft && (hasFields || view.submitted) && <>
        {!view.submitted && !closed && reviewAffective && <p className="small">Перед отправкой проверьте все восемь оценок каждого лота. Пропущенные можно заполнить здесь.</p>}
        {view.method === 'sca-103-2024' && !view.submitted && !closed && stage !== undefined && canSubmit && <div role="group" aria-label="Дозаполнить ранние оценки">
          <button type="button" className="chip" aria-pressed={correction === 0} onClick={() => setEarlier(correction === 0 ? undefined : 0)}>
            Сухой аромат
          </button>
          <button type="button" className="chip" aria-pressed={correction === 2} onClick={() => setEarlier(correction === 2 ? undefined : 2)}>
            Аромат напитка
          </button>
        </div>}
        <RoomCvaBallot method={view.method} lots={draft} selectedId={selectedLot} onSelect={selectLot} affectiveFields={view.method === 'sca-104-2024' && !view.submitted && !closed ? affectiveFields : undefined}
          descriptiveIndices={view.method === 'sca-103-2024' && !view.submitted && !closed ? fields?.indices.filter(i => i < 7) : undefined}
          descriptiveFinal={fields?.showReview} disabled={busy || Boolean(view.submitted || closed || readiness?.ownReady)} onChange={update} />
        {readiness && !view.submitted && !closed && <>
          {readiness.ownReady && <p role="status">Вы готовы. Ожидаем следующий проход.</p>}
          <button type="button" className="btn" disabled={busy} onClick={() => void act('ready',!readiness.ownReady)}>
            {readiness.ownReady ? 'Вернуться к оценке' : 'Готов к следующему проходу'}
          </button>
        </>}
        {!view.submitted && !closed && canSubmit && correction === undefined &&
          <button type="button" className="btn" disabled={busy || draft.some(card => view.method === 'sca-103-2024' ? card.intensity.some(value => value === null) : affectiveScore(card) === null)}
            onClick={() => void act('submit')}>Отправить оценки</button>}
      </>}
      {view.submitted && !closed && <p>Оценки приняты. Ждём раскрытия ведущим.</p>}
      {view.descriptiveResults && showResults && <section aria-label="Итоги сессии">
        <h2>Описание по лотам</h2>
        <RoomResultsParticipation view={view} />
        <RoomResultsShare view={view} />
        {view.descriptiveResults.map(lot => <section key={lot.name}>
          <h3>{lot.name} · карточек {roomLotCardCount(view.joined,lot.count)}</h3>
          <DescriptiveDiscussion lot={lot} />
          <ul aria-label="Средняя интенсивность">{lot.intensity.map(value =>
            <li key={value.section}>{value.section}: {value.mean?.toLocaleString('ru-RU',{maximumFractionDigits:1}) ?? 'нет данных'} · ответов {value.count}</li>)}</ul>
          {lot.tags.map(group => <section key={group.title}>
            <h4>{group.title}</h4>
            <p>Проверили группу: {group.denominator}</p>
            {group.frequencies.length ? <ul>{group.frequencies.map(tag =>
              <li key={tag.label}>{tag.label}: {tag.count} из {group.denominator}</li>)}</ul> : <p>{group.denominator ? 'Дескрипторы не выбраны' : 'Нет данных'}</p>}
          </section>)}
        </section>)}
      </section>}
      {view.results && showResults && <section aria-label="Итоги сессии">
        <h2>Итоги по лотам</h2>
        <RoomResultsParticipation view={view} />
        <RoomResultsShare view={view} />
        <AffectiveDiscussion results={view.results} />
        <ul>{view.results.map(result => <li key={result.name}>{result.name}: {result.mean?.toLocaleString('ru-RU') ?? 'нет данных'} · карточек {roomLotCardCount(view.joined,result.count)} · разброс {result.spread?.toLocaleString('ru-RU') ?? 'нет данных'}</li>)}</ul>
      </section>}
    </>}
    {(notice || connectionNotice) && <p role="status">{notice || connectionNotice}</p>}
  </section>
}

export function RoomEntry({id,onBack}:{id:string;onBack:()=>void}) {
  // A saved key only opens the recovery screen; the server's
  // joinedAsParticipant decides participation, and availability gates joining.
  const [hosted] = useState(() => activeHostedRoom() === id)
  const [known] = useState(() => hosted || hasRoomSession(id))
  const [enabled,setEnabled] = useState<boolean>()
  useEffect(() => {
    if (hosted) return
    let stopped = false
    let next: ReturnType<typeof setTimeout>
    const controller = new AbortController()
    const check = async () => {
      const status = await roomAvailability(AbortSignal.any([controller.signal,AbortSignal.timeout(3500)]))
      if (stopped) return
      setEnabled(status.enabled)
      if (!status.enabled) next = setTimeout(() => void check(), 3500)
    }
    void check()
    return () => { stopped = true; controller.abort(); clearTimeout(next) }
  },[hosted])
  if (known) return <RoomLobbyView id={id} onBack={onBack} canJoin={enabled} />
  if (enabled === undefined) return <p>Открываем комнату…</p>
  if (!enabled) return <section><button className="back" onClick={onBack}>← Каппинг</button>
    <h1>Комната каппинга</h1><p>Совместный режим пока недоступен.</p></section>
  return <RoomLobbyView id={id} onBack={onBack} canJoin={enabled} />
}
