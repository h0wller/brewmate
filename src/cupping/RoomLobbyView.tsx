import { useEffect, useRef, useState } from 'react'
import { RoomStageTimer } from './RoomStageTimer'
import { RoomCvaBallot } from './RoomCvaBallot'
import { fetchRoom, roomCommand, roomCredential, roomAvailability, type LobbyView } from './roomClient'
import { roomInvite } from './roomInvite'
import { affectiveScore, blankCva, readCva, type CvaRecord } from './cva'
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

function readDraft(id:string, lots:string[]) {
  const blank = lots.map((name,index) => ({...blankCva(),id:String(index+1),name}))
  const existing = readCva(localStorage.getItem('bm-room-draft:' + id))
  return existing.length === blank.length && existing.every((c,i) => c.id === blank[i].id && c.name === blank[i].name)
    ? existing : blank
}

// Only the third pass opens final submission. Earlier dry/wet marks can
// be corrected separately on that pass if the group moved ahead.
const stageFields = [
  {indices:[0],showReview:false}, undefined,
  {indices:[1],showReview:false}, undefined,
  {indices:[2,3,4,5,6],showReview:false},
  {indices:[2,3,4,5,6],showReview:false},
  {indices:[2,3,4,5,6,7],showReview:true},
] as const

export function RoomLobbyView({id,onBack}:{id:string;onBack:()=>void}) {
  const [snapshot,setSnapshot] = useState<{view: LobbyView; receivedAt: number}>()
  const view = snapshot?.view
  const closed = Boolean(view?.revealed || view?.results)
  const [openPanel,setPanel] = useState<'stages'|'results'>()
  const [earlier,setEarlier] = useState<0|2>()
  const stage = view?.clock?.stageIndex
  const canSubmit = view?.canSubmit ?? (stage === undefined)
  const correction = canSubmit && stage !== undefined ? earlier : undefined
  const fields = stage === undefined ? undefined : stageFields[correction ?? stage]
  const hasFields = stage === undefined || fields !== undefined
  const showResults = Boolean(view?.results) && openPanel !== 'stages'
  const acceptSnapshot = (value: LobbyView) => setSnapshot({ view:value, receivedAt:performance.now() })
  const [notice,setNotice] = useState('')
  const [connectionNotice,setConnectionNotice] = useState('')
  const [busy,setBusy] = useState(false)
  const [draft,setDraft] = useState<CvaRecord[]>()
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
            if (snapshot.revealed || snapshot.results) return
          }
        } catch (error) {
          if (!stopped && revision === generation.current) setConnectionNotice(error instanceof Error ? error.message : 'Нет связи с комнатой.')
        }
      }
      if (!stopped) next = setTimeout(() => void poll(),document.visibilityState === 'visible' ? 3500 : 8000)
    }
    void poll()
    return () => { stopped = true; controller.abort(); clearTimeout(next) }
  },[id])

  const startDraft = (current: LobbyView) => {
    try { setDraft(readDraft(id,current.lots)) }
    catch { setNotice('Не удалось прочитать черновик. Существующие данные не изменены.') }
  }

  async function act(action: 'join'|'join-host'|'start'|'advance'|'pause'|'resume'|'submit'|'reveal', partialConfirmed = false) {
    if (working.current) return
    working.current = true
    generation.current++
    setBusy(true)
    setNotice('')
    try {
      acceptSnapshot(await roomCommand(id,roomCredential(id).key,action,action === 'submit' ? draft : undefined,view?.clock?.stageIndex,partialConfirmed))
      setConnectionNotice('')
      if (action === 'reveal') setPanel('results')
    }
    catch (error) { setNotice(error instanceof Error ? error.message : 'Нет связи с комнатой.') }
    finally { working.current = false; setBusy(false) }
  }

  function update(lotId:string,patch:Partial<CvaRecord>) {
    if (!draft || working.current) return
    const next = draft.map(card => card.id === lotId ? {...card,...patch} : card)
    try { localStorage.setItem('bm-room-draft:' + id,JSON.stringify(next)); setDraft(next) }
    catch { setNotice('Не удалось сохранить черновик. Предыдущий вариант не изменён.') }
  }

  return <section>
    <button className="back" onClick={onBack}>← Каппинг</button>
    <h1>Комната каппинга</h1>
    <p className="small">Оценка качества · SCA‑104</p>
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
        <button type="button" className="btn" disabled={busy || view.joined !== view.target} onClick={() => void act('start')}>Начать каппинг</button>
      </>}
      {!view.progress && !view.joinedAsParticipant && view.phase === 'waiting' &&
        <button type="button" className="btn" disabled={busy} onClick={() => void act('join')}>Войти участником</button>}
      {!view.progress && view.joinedAsParticipant && view.phase === 'waiting' && <p>Вы в комнате. Ожидаем ведущего.</p>}
      {view.results && <div role="group" aria-label="Экран комнаты">
        <button type="button" className={'chip' + (!showResults ? ' on' : '')} aria-pressed={!showResults}
          onClick={() => setPanel('stages')}>К этапам</button>
        <button type="button" className={'chip' + (showResults ? ' on' : '')} aria-pressed={showResults}
          onClick={() => setPanel('results')}>Результаты</button>
      </div>}
      {view.clock && !showResults && <section aria-label="Общий таймер">
        {closed && <p>Каппинг завершён. Оценки больше не меняются.</p>}
        {closed && !view.results && view.joinedAsParticipant && <p>Ваша карточка не была отправлена до завершения.</p>}
        <h2>{view.clock.current.label}</h2>
        <RoomStageTimer clock={view.clock} receivedAt={snapshot!.receivedAt} stopped={closed}
          canControl={Boolean(view.progress)} busy={busy} onAdvance={() => void act('advance')}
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
      {view.progress && view.phase === 'running' && !closed && <>
        <p>Сдали оценки: {view.progress.submitted} из {view.target}</p>
        <ul>{view.progress.people.map(person => <li key={person.number}>Участник {person.number}: {person.submitted ? 'сдал' : 'в процессе'}</li>)}</ul>
        <button type="button" className="btn" disabled={busy || view.progress.submitted !== view.target} onClick={() => void act('reveal')}>Открыть результаты</button>
        {view.progress.submitted >= 2 && view.progress.submitted < view.target &&
          <button type="button" className="btn secondary" disabled={busy} onClick={() => {
            if (window.confirm('Завершить комнату без оставшихся карточек? После раскрытия дослать оценки нельзя.'))
              void act('reveal',true)
          }}>Завершить без оставшихся оценок</button>}
      </>}
      {view.joinedAsParticipant && view.phase === 'running' && !showResults && !draft && (hasFields || view.submitted) &&
        <button type="button" className="btn" onClick={() => startDraft(view)}>Открыть мою карточку</button>}
      {view.joinedAsParticipant && view.phase === 'running' && !showResults && !view.submitted && !closed && !hasFields &&
        <p>На этом этапе ничего заполнять не нужно. Черновик сохранён, если вы уже внесли оценки.</p>}
      {view.joinedAsParticipant && view.phase === 'running' && !showResults && draft && (hasFields || view.submitted) && <>
        {!view.submitted && !closed && stage !== undefined && canSubmit && <div role="group" aria-label="Дозаполнить ранние оценки">
          <button type="button" className="chip" aria-pressed={correction === 0} onClick={() => setEarlier(correction === 0 ? undefined : 0)}>
            Сухой аромат
          </button>
          <button type="button" className="chip" aria-pressed={correction === 2} onClick={() => setEarlier(correction === 2 ? undefined : 2)}>
            Аромат напитка
          </button>
        </div>}
        <RoomCvaBallot method="sca-104-2024" lots={draft} affectiveFields={view.submitted || closed ? undefined : fields}
          disabled={busy || Boolean(view.submitted || closed)} onChange={update} />
        {!view.submitted && !closed && canSubmit && correction === undefined &&
          <button type="button" className="btn" disabled={busy || draft.some(card => affectiveScore(card) === null)}
            onClick={() => void act('submit')}>Отправить оценки</button>}
      </>}
      {view.submitted && !closed && <p>Оценки приняты. Ждём раскрытия ведущим.</p>}
      {view.results && showResults && <section aria-label="Итоги сессии">
        <h2>Итоги по лотам</h2>
        <ul>{view.results.map(result => <li key={result.name}>{result.name}: {result.mean?.toLocaleString('ru-RU') ?? 'нет данных'} · ответов {result.count} · разброс {result.spread?.toLocaleString('ru-RU') ?? 'нет данных'}</li>)}</ul>
        {view.participantResults && <>
          <h3>Карточки участников</h3>
          <ul>{view.participantResults.map(person => <li key={person.number}>Участник {person.number}: {person.count
            ? `${person.count} лот. · среднее ${person.mean?.toLocaleString('ru-RU')}` : 'не сдал'}</li>)}</ul>
        </>}
      </section>}
    </>}
    {(notice || connectionNotice) && <p role="status">{notice || connectionNotice}</p>}
  </section>
}

export function RoomEntry({id,onBack}:{id:string;onBack:()=>void}) {
  const [enabled,setEnabled] = useState<boolean>()
  useEffect(() => {
    const controller = new AbortController()
    void roomAvailability(AbortSignal.any([controller.signal,AbortSignal.timeout(3500)])).then(status => {
      if (!controller.signal.aborted) setEnabled(status.enabled)
    })
    return () => controller.abort()
  },[])
  if (enabled === undefined) return <p>Открываем комнату…</p>
  if (!enabled) return <section><button className="back" onClick={onBack}>← Каппинг</button>
    <h1>Комната каппинга</h1><p>Совместный режим пока недоступен.</p></section>
  return <RoomLobbyView id={id} onBack={onBack} />
}
