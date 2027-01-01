import type { ReactNode } from 'react'
import { normalizeParticipantName, PARTICIPANT_NAME_MAX } from './participantName'
import { useCallback, useEffect, useId, useRef, useState } from 'react'
import { RoomStageTimer } from './RoomStageTimer'
import { RoomCvaBallot, type RoomCvaDraft } from './RoomCvaBallot'
import { activeHostedRooms, markRoomEnded, RoomExpiredError, fetchRoom, hasRoomSession, roomCommand, roomCredential, roomAvailability, type LobbyView } from './roomClient'
import { roomInvite } from './roomInvite'
import { downloadText } from '../download'
import { readSavedRoomDraft, isExpiredRoom, isUnsubmittedRoom } from './roomDraftRecovery'
import { SavedRoomDraftDownload } from './SavedRoomDraftDownload'
import { roomLotCardCount, roomResultsCoverage, roomResultsText } from './roomResultsText'
import { saveRoomReport } from './roomReportArchive'
import { registerRoomExitGuard, setRoomActivity } from './roomActivity'
import { withJournalMutation } from '../journalMutation'
import { affectiveScore, blankCva, readCva, CVA_SECTIONS, CVA_DEFECTS, validScale } from './cva'
import qr from './vendor/qrcode.js'


function InviteCode({ invite }: {invite:string}) {
  const code = qr(0,'M')
  code.addData(invite,'Byte')
  code.make()
  const size = code.getModuleCount()
  const squares: string[] = []
  for (let row=0; row<size; row++) for (let col=0; col<size; col++)
    if (code.isDark(row,col)) squares.push(`M${col+4} ${row+4}h1v1h-1z`)
  return <svg className="room-invite-qr" width="220" height="220" viewBox={`0 0 ${size+8} ${size+8}`} role="img"
    aria-label="QR-код для входа в комнату" shapeRendering="crispEdges">
    <rect width="100%" height="100%" fill="white" />
    <path d={squares.join('')} fill="black" />
  </svg>
}

function RoomInvitation({invite, descriptive, ready, children}:{invite:string;descriptive:boolean;ready:boolean;children:ReactNode}) {
  const [copyState,setCopyState] = useState<'idle'|'copying'|'copied'|'manual'>('idle')
  async function copy() {
    setCopyState('copying')
    try {
      await navigator.clipboard.writeText(invite)
      setCopyState('copied')
    } catch {
      setCopyState('manual')
    }
  }
  return <section className="room-invitation" aria-label="Приглашение участников">
    <button type="button" disabled={copyState === 'copying'} className={ready ? 'btn secondary' : 'btn'} onClick={() => void copy()}>Скопировать ссылку</button>
    <p className="small" role="status">{copyState === 'copying' ? 'Копируем…'
      : copyState === 'copied' ? 'Ссылка скопирована.'
      : copyState === 'manual' ? 'Не удалось скопировать. Выделите ссылку вручную.' : ''}</p>
    {copyState === 'manual' && <label className="room-invite-manual">Ссылка для копирования
      <input type="text" readOnly value={invite} onFocus={event => event.currentTarget.select()} />
    </label>}
    {ready && children}
    <InviteCode invite={invite} />
    <a href={invite}>Ссылка для участника</a>
    {!ready && children}
    {descriptive && <p className="small">Если участник не может войти, обновите BrewMate на его устройстве.</p>}
  </section>
}

/** Room-only lock may cover a short authenticated command; the global journal
 * lock is only taken for synchronous local read/write. Reject concurrent room
 * mutations rather than letting an older card overwrite the working copy. */
function withRoomDraftLock<T>(id:string, operation:() => Promise<T>):Promise<T> {
  if (!navigator.locks) return Promise.reject(new Error('Безопасная запись комнаты недоступна.'))
  return navigator.locks.request('brewmate:room-draft-action:' + id,{mode:'exclusive',ifAvailable:true},lock => {
    if (!lock) throw new Error('В другой вкладке сохраняются оценки или отправляется карточка.')
    return operation()
  })
}

function readDraft(id:string, lots:string[], descriptive:boolean) {
  const blank = lots.map((name,index) => ({...blankCva(),id:String(index+1),name}))
  const raw = localStorage.getItem('bm-room-draft:' + id)
  if (raw === null) return {cards:blank,raw}
  const existing = readCva(raw)
  if (existing.length !== blank.length || existing.some((c,i) => c.id !== blank[i].id || c.name !== blank[i].name)) throw new Error('Room draft identity mismatch')
  if (!descriptive) return {cards:existing,raw}
  const cards = existing.map(card => {
    const reviewed:unknown = (card as RoomCvaDraft).tagGroupsReviewed
    return {...card, tagGroupsReviewed:card.tags.map((tags,i) => tags.length > 0 || (Array.isArray(reviewed) && reviewed[i] === true))}
  })
  return {cards,raw}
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
  return topics.length ? <div className="room-discussion">
    <h4>Что обсудить</h4>
    <p>Наибольшая разница интенсивности (0–15):</p>
    <ul>{topics.map(item => item.range && <li key={item.section}>
      {item.section}: от {item.range.min} до {item.range.max} · ответов {item.count}
    </li>)}</ul>
  </div> : <p>В присланных карточках оценки интенсивности совпали.</p>
}

function AffectiveDiscussion({results}:{results:NonNullable<LobbyView['results']>}) {
  const compared = results.flatMap(({name,count,spread}) => count >= 2 && spread != null ? [{name,count,spread}] : [])
  if (!compared.length) return <p>{results.some(result => result.count >= 2)
    ? 'Для сравнения нет данных.' : 'Для сравнения нужно хотя бы две карточки на лот.'}</p>
  const topics = largestDifferences(compared, item => item.spread)
  if (!topics.length) return <p>{results.length === 1 ? 'Оценки дегустаторов совпали.'
    : 'На лотах с двумя или более карточками итоговые оценки совпали.'}</p>
  return <div className="room-discussion">
    <h3>Что обсудить</h3>
    {results.length === 1
      ? <p>Разница между высшей и низшей оценками: {resultNumber(topics[0].spread)}. Что вы заметили во вкусе?</p>
      : <>
        <p>Наибольший разброс:</p>
        <ul>{topics.map(item => <li key={item.name}>
          {item.name}: разница в баллах: {resultNumber(item.spread)} · ответов {item.count}
        </li>)}</ul>
      </>}
  </div>
}

function RoomResultsParticipation({view}:{view:LobbyView}) {
  const coverage = roomResultsCoverage(view)
  if (view.revealed !== true) return null
  const people = view.revealedRoster ?? view.progress?.people.map(person => ({...person,name:null}))
  return <>
    {coverage && <p className="room-result-coverage">В итогах {coverage.included} из {coverage.joined} карточек.
      {coverage.included < coverage.joined && ' Неотправленные карточки не учитываются.'}</p>}
    {people && <ul className="room-participants" aria-label="Карточки участников">{people.map(person => {
        const quality = view.participantResults?.find(item => item.number === person.number)
        return <li className="room-participant-result" key={person.number}>Участник {person.number}{person.name && <> · <strong>{person.name}</strong></>}: {person.submitted ? 'в итогах' : 'не вошёл в итоги'}
          {person.submitted && quality?.mean != null ? ` · среднее ${resultNumber(quality.mean)}` : ''}
        </li>
      })}</ul>}
  </>
}

function RoomNameForm({label,busy,onJoin}:{label:string;busy:boolean;onJoin:(name:string)=>void}) {
  const [name,setName] = useState('')
  const [invalid,setInvalid] = useState(false)
  const hint = useId()
  return <form onSubmit={event => {
    event.preventDefault()
    const value = normalizeParticipantName(name)
    if (!value) {
      setInvalid(true)
      event.currentTarget.querySelector('input')?.focus()
      return
    }
    onJoin(value)
  }}>
    <label>Имя или псевдоним
      <input required maxLength={PARTICIPANT_NAME_MAX} name="participant-name" autoComplete="off" value={name}
        aria-describedby={hint} aria-invalid={invalid || undefined}
        onChange={event=>{setName(event.target.value);setInvalid(false)}} />
    </label>
    <button type="submit" className="btn" disabled={busy}>{label}</button>
    <p id={hint} className="small">{invalid ? 'Введите имя или псевдоним (до 80 символов).' : 'До раскрытия имя видно только вам. После — ведущему и отправившим оценки. История с именами, экспорт без имён.'}</p>
  </form>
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

// fetch rejects with TypeError offline and with TimeoutError/AbortError on a slow link.
const isNetworkError = (error:unknown) => !(error instanceof Error) || error instanceof TypeError ||
  error.name === 'TimeoutError' || error.name === 'AbortError'

export function RoomLobbyView({id,onBack,canJoin}:{id:string;onBack:()=>void;canJoin?:boolean}) {
  const activityOwner = useRef({})
  const [snapshot,setSnapshot] = useState<{view: LobbyView; receivedAt: number}>()
  const view = snapshot?.view
  const [expired,setExpired] = useState(() => isExpiredRoom(id))
  const hasResults = Boolean(view?.results || view?.descriptiveResults)
  const localUnsubmitted = !view && isUnsubmittedRoom(id)
  const closed = Boolean(view?.revealed || view?.cancelled || hasResults || expired || localUnsubmitted)
  const [openPanel,setPanel] = useState<'stages'|'results'>()
  const [earlier,setEarlier] = useState<0|2>()
  const submitHintId = useId()
  const ballotBox = useRef<HTMLDivElement>(null)
  const finalReviewHeading = useRef<HTMLHeadingElement>(null)
  const stage = view?.clock?.stageIndex
  const hint = view?.clock?.current.hint
  const stageHint = stage === 0 && !view?.progress && hint === 'Оцените сухой аромат. Подтвердите заливку.'
    ? 'Оцените сухой аромат. Заливку подтвердит ведущий.'
    : hint
  const readiness = view?.stageReadiness
  const waitingForParticipants = readiness?.ready !== undefined && readiness.ready !== view?.target
  const canSubmit = view?.canSubmit ?? (stage === undefined)
  const reviewAffective = view?.method === 'sca-104-2024' && stage === 6 && canSubmit
  const correction = view?.method === 'sca-103-2024' && canSubmit && stage !== undefined ? earlier : undefined
  const fields = stage === undefined ? undefined : stageFields[correction ?? stage]
  const affectiveFields = reviewAffective ? {indices:[0,1,2,3,4,5,6,7],showReview:true} : fields
  const hasFields = stage === undefined || fields !== undefined
  const showResults = hasResults && openPanel !== 'stages'
  const resultsHeading = useRef<HTMLHeadingElement>(null)
  useEffect(() => {
    if (!showResults) return
    const heading = resultsHeading.current
    heading?.focus({preventScroll:true})
    heading?.scrollIntoView({block:'start',behavior:'instant'})
  },[showResults])

  const [notice,setNotice] = useState('')
  const blockedWrite = useRef(false)
  const commandState = useRef('')
  const commandError = useRef('')
  const [archiveStatus,setArchiveStatus] = useState<'saving'|'saved'|'failed'>()
  const archiveQueue = useRef<Promise<boolean>|undefined>(undefined)
  const archiveFailed = useRef(false)
  const archive = useCallback((value:LobbyView) => {
    if (archiveQueue.current) return archiveQueue.current
    setRoomActivity(activityOwner.current,true)
    setArchiveStatus('saving')
    const operation = withJournalMutation(() => {
      const report = saveRoomReport(id,value)
      if (report) markRoomEnded(id,'archived')
      return report
    }).then(report => {
      if (!report) throw new Error('Room report not saved')
      archiveFailed.current = false
      setArchiveStatus('saved')
      window.dispatchEvent(new Event('brewmate-room-report'))
      return true
    }).catch(() => {
      archiveFailed.current = true
      setArchiveStatus('failed')
      return false
    }).finally(() => { archiveQueue.current = undefined })
    archiveQueue.current = operation
    return operation
  },[id])
  const acceptSnapshot = useCallback((value: LobbyView) => {
    setSnapshot({ view:value, receivedAt:performance.now() })
    // A command error stays until the room or this taster's state moves on; draft errors are not touched.
    const state = [value.clock?.stageIndex,value.clock?.stageVisit,value.stageReadiness?.ownReady,value.submitted,value.phase].join()
    if (state !== commandState.current) {
      const stale = commandError.current
      setNotice(current => current === stale ? '' : current)
    }
    commandState.current = state
    if (!value.revealed && !value.cancelled) setRoomActivity(activityOwner.current,true)
    if (value.revealed && (value.results || value.descriptiveResults)) void archive(value)
    const withoutReport = value.revealed && !value.progress && !value.submitted && !value.results && !value.descriptiveResults
    if (value.cancelled || withoutReport) {
      try {
        markRoomEnded(id,value.cancelled ? 'cancelled' : 'unsubmitted')
        window.dispatchEvent(new Event('brewmate-room-report'))
      } catch { setNotice('Не удалось убрать закрытую комнату из списка. Откройте её снова для повтора.') }
    }
  },[archive,id])
  const finish = async () => {
    if ((!view?.revealed && !view?.cancelled) || archiveStatus === 'saving') return
    if (hasResults && !await archive(view)) return
    onBack()
  }
  const expire = useCallback(() => {
    setExpired(true)
    try { markRoomEnded(id,'expired'); window.dispatchEvent(new Event('brewmate-room-report')) }
    catch { /* Leave existing journal data untouched. */ }
  },[id])
  const stageHeading = useRef<HTMLHeadingElement>(null)
  const previousStage = useRef<number|undefined>(undefined)
  useEffect(() => {
    if (stage !== undefined && stage !== previousStage.current && !closed) stageHeading.current?.focus()
    previousStage.current = stage
  },[stage,closed])
  const [connectionNotice,setConnectionNotice] = useState('')
  const [busy,setBusy] = useState(false)
  const [draft,setDraft] = useState<RoomCvaDraft[]>()
  const draftRef = useRef<RoomCvaDraft[]|undefined>(undefined)
  const draftRaw = useRef<string|null>(null)
  const draftAttempted = useRef(false)
  const draftQueue = useRef<Promise<void>>(Promise.resolve())
  const [draftPending,setDraftPending] = useState(false)
  const pendingWrite = useRef(false)
  const [draftFailed,setDraftFailed] = useState(false)
  const [selectedLot,setSelectedLot] = useState<string>()
  const selectedLotKey = 'bm-room-selected-lot:' + id
  useEffect(() => {
    setRoomActivity(activityOwner.current,Boolean(view && !closed) || draftPending || draftFailed || archiveStatus === 'saving' || archiveStatus === 'failed')
  },[view,closed,draftPending,draftFailed,archiveStatus])
  const working = useRef(false)
  const mounted = useRef(false)
  useEffect(() => {
    const owner = activityOwner.current
    mounted.current = true
    const unregister = registerRoomExitGuard(() => {
      if (pendingWrite.current || archiveQueue.current || working.current) {
        setNotice('Дождитесь окончания операции, прежде чем выйти из комнаты.')
        return false
      }
      if (blockedWrite.current || archiveFailed.current)
        return window.confirm('Есть несохранённые оценки или итоги. Скачайте данные перед выходом. Выйти без сохранения?')
      return true
    })
    return () => {
      mounted.current = false
      unregister()
      void Promise.allSettled([draftQueue.current,archiveQueue.current]).then(() => {
        if (!mounted.current) setRoomActivity(owner,false)
      })
    }
  },[])
  useEffect(() => {
    if (!draftPending && !draftFailed && archiveStatus !== 'saving' && archiveStatus !== 'failed' && !busy) return
    const warn = (event:BeforeUnloadEvent) => { event.preventDefault(); event.returnValue = '' }
    window.addEventListener('beforeunload',warn)
    return () => window.removeEventListener('beforeunload',warn)
  },[draftPending,draftFailed,archiveStatus,busy])
  const generation = useRef(0)
  const invite = roomInvite(location.origin,id)

  useEffect(() => {
    if (expired) return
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
            if (snapshot.revealed || snapshot.cancelled || snapshot.results || snapshot.descriptiveResults) return
          }
        } catch (error) {
          if (!stopped && revision === generation.current && error instanceof RoomExpiredError) { expire(); return }
          if (!stopped && revision === generation.current) setConnectionNotice(!isNetworkError(error) ? (error as Error).message : 'Нет связи с комнатой. Подключитесь к интернету, комната откроется автоматически.')
        }
      }
      if (!stopped) next = setTimeout(() => void poll(),document.visibilityState === 'visible' ? 3500 : 8000)
    }
    void poll()
    return () => { stopped = true; controller.abort(); clearTimeout(next) }
  },[id,acceptSnapshot,expire,expired])

  const startDraft = useCallback((current: LobbyView) => {
    draftAttempted.current = true
    try {
      const loaded = readDraft(id,current.lots,current.method === 'sca-103-2024')
      draftRef.current = loaded.cards
      draftRaw.current = loaded.raw
      blockedWrite.current = false
      setDraftFailed(false)
      setDraft(loaded.cards)
      setNotice('')
    }
    catch { setNotice('Не удалось прочитать черновик. Существующие данные не изменены.'); return }
    try { setSelectedLot(sessionStorage.getItem(selectedLotKey) ?? undefined) }
    catch { setSelectedLot(undefined) }
  },[id,selectedLotKey])
  useEffect(() => {
    if (view?.joinedAsParticipant && view.phase === 'running' && !closed && hasFields && !draftAttempted.current) startDraft(view)
  },[view,closed,hasFields,startDraft])

  function selectLot(lotId:string) {
    setSelectedLot(lotId)
    try { sessionStorage.setItem(selectedLotKey,lotId) } catch { /* The lot still opens if storage is unavailable. */ }
  }

  async function act(action: 'join'|'join-host'|'start'|'advance'|'previous'|'pause'|'resume'|'submit'|'reveal'|'ready'|'cancel', partialConfirmed = false, expectedParticipants?:number, expectedReady?:number, participantName?:string) {
    const needsCurrentDraft = action === 'submit' || (action === 'ready' && partialConfirmed)
    if (working.current || (needsCurrentDraft && (pendingWrite.current || blockedWrite.current))) return
    working.current = true
    generation.current++
    setBusy(true)
    setNotice('')
    try {
      const command = (cards?:RoomCvaDraft[]) => roomCommand(id,roomCredential(id).key,action,cards,view?.clock?.stageIndex,partialConfirmed,view?.method,expectedParticipants,expectedReady,participantName,view?.clock?.stageVisit)
      const next = needsCurrentDraft ? await withRoomDraftLock(id,async () => {
        let cards:RoomCvaDraft[]|undefined
        try {
          cards = await withJournalMutation(() => {
            if (!draftRef.current || localStorage.getItem('bm-room-draft:' + id) !== draftRaw.current)
              throw new Error('Черновик изменён в другой вкладке.')
            return action === 'submit' ? structuredClone(draftRef.current) : undefined
          })
        } catch (error) {
          blockedWrite.current = true
          setDraftFailed(true)
          throw error
        }
        // The global journal lock is released before this request.
        return command(cards)
      }) : await command()
      acceptSnapshot(next)
      setConnectionNotice('')
      if (action === 'reveal') setPanel('results')
    }
    catch (error) {
      if (error instanceof RoomExpiredError) expire()
      else {
        commandError.current = isNetworkError(error) ? 'Нет связи с комнатой. Действие не подтверждено — повторите, когда связь вернётся.' : (error as Error).message
        setNotice(commandError.current)
      }
    }
    finally { working.current = false; setBusy(false) }
  }

  function persistDraft(next:RoomCvaDraft[]) {
    setRoomActivity(activityOwner.current,true)
    pendingWrite.current = true
    setDraftPending(true)
    const key = 'bm-room-draft:' + id
    const bytes = JSON.stringify(next)
    const pending = draftQueue.current.then(async () => {
      if (blockedWrite.current) return
      await withRoomDraftLock(id,() => withJournalMutation(() => {
        if (localStorage.getItem(key) !== draftRaw.current) throw new Error('Room draft changed')
        localStorage.setItem(key,bytes)
        if (localStorage.getItem(key) !== bytes) throw new Error('Room draft write failed')
        draftRaw.current = bytes
      }))
    }).catch(() => {
      blockedWrite.current = true
      setDraftFailed(true)
      setNotice('Черновик не сохранён: память недоступна или другая вкладка изменила запись. Не отправляйте оценки до восстановления.')
    })
    draftQueue.current = pending
    void pending.finally(() => { if (draftQueue.current === pending) { pendingWrite.current = false; setDraftPending(false) } })
  }
  function update(lotId:string,patch:Partial<RoomCvaDraft>) {
    if (!draftRef.current || working.current || readiness?.ownReady || blockedWrite.current) return
    const next = draftRef.current.map(card => card.id === lotId ? {...card,...patch} : card)
    draftRef.current = next
    setDraft(next)
    persistDraft(next)
  }
  function retryDraft() {
    if (draftPending || !draftRef.current) return
    blockedWrite.current = false
    setDraftFailed(false)
    setNotice('')
    persistDraft(draftRef.current)
  }

  const incompleteCard = (card: RoomCvaDraft) => view?.method === 'sca-103-2024'
    ? card.intensity.some(value => value === null) : affectiveScore(card) === null
  const submitGaps = view && draft && !view.submitted && !closed ? draft.filter(incompleteCard) : []
  const missing = (card: RoomCvaDraft) => {
    const descriptive = view?.method === 'sca-103-2024'
    const index = descriptive ? card.intensity.findIndex(value => value === null)
      : card.quality.findIndex(value => !validScale(value,1,9))
    if (index >= 0) return {kind:'scale' as const,index,descriptive,label:[...CVA_SECTIONS,'Общее впечатление'][index]}
    const defective = card.defective.filter(Boolean).length
    if (defective && !Object.hasOwn(CVA_DEFECTS,card.defect)) return {kind:'defect' as const,label:'Тип дефекта'}
    const cup = defective < 5 ? card.defective.findIndex((flag,i)=>flag && !card.uneven[i]) : -1
    if (cup >= 0) return {kind:'uneven' as const,cup,label:'Неоднородность · чашка '+(cup+1)}
    if (!card.reviewed) return {kind:'confirm' as const,label:'Проверка пяти чашек'}
    return {kind:'review' as const,label:'Проверка пяти чашек'}
  }
  function jumpToGap(card: RoomCvaDraft) {
    const target = missing(card)
    selectLot(card.id)
    if (target.kind === 'scale' && target.descriptive) setEarlier(target.index === 0 ? 0 : target.index === 1 ? 2 : undefined)
    requestAnimationFrame(() => {
      const box = ballotBox.current
      const field = target.kind === 'scale'
        ? [...(box?.querySelectorAll<HTMLSelectElement>('.cp-scale select') ?? [])]
          .find(select => [...(select.labels ?? [])].some(label => label.textContent?.trim() ===
            (target.descriptive ? 'Интенсивность: ' : 'Качество: ') + target.label))
        : target.kind === 'defect' ? box?.querySelector<HTMLSelectElement>('.cva-cup-defect select')
        : target.kind === 'confirm' ? box?.querySelector<HTMLInputElement>('.cva-cup-confirm input')
        : target.kind === 'uneven' ? box?.querySelectorAll<HTMLButtonElement>('.cva-cup-choice')[target.cup]
        : box?.querySelector<HTMLFieldSetElement>('.cva-cup-review')
      if (!field) return
      for (let ancestor = field.parentElement; ancestor && ancestor !== ballotBox.current; ancestor = ancestor.parentElement) {
        if (ancestor instanceof HTMLDetailsElement) ancestor.open = true
      }
      field.focus()
    })
  }

  const message = notice || connectionNotice
  // While the readiness button is on screen the message sits beside it, not under the tab bar.
  const readyBlock = Boolean(view?.joinedAsParticipant && view.phase === 'running' && !showResults && draft && hasFields && readiness && !view.submitted && !closed)
  const draftRecovery = draftFailed && draft && <section aria-label="Восстановление черновика">
    <p>Текущая карточка не подтверждена в хранилище. Скачайте её, повторите сохранение или откройте сохранённые оценки.</p>
    <button type="button" className="btn secondary" disabled={draftPending} onClick={retryDraft}>Повторить сохранение</button>
    <button type="button" className="btn secondary" onClick={() => downloadText('brewmate-cupping-my-draft.json',JSON.stringify(draft,null,2))}>Скачать мой черновик</button>
    {view && <button type="button" className="btn secondary" disabled={draftPending} onClick={() => {
      if (window.confirm('Открыть сохранённый черновик? Несохранённые изменения заменятся.')) startDraft(view)
    }}>Открыть сохранённые оценки</button>}
  </section>

  const finishBlock = view && closed && <section aria-label="Завершение каппинга">
        {view.cancelled && <p role="status">Каппинг отменён ведущим. Оценки не раскрыты.</p>}
        {hasResults && <p className="small" role="status">{archiveStatus === 'saved'
          ? 'Итоги сохранены в истории каппингов на этом устройстве.'
          : archiveStatus === 'saving' || archiveStatus === undefined ? 'Сохраняем итоги…' : 'Итоги не удалось сохранить. Скачайте их или нажмите «Завершить и выйти» для повторной попытки.'}</p>}
        <button type="button" className="btn" disabled={archiveStatus === 'saving'} onClick={() => void finish()}>{hasResults ? 'Завершить и выйти' : 'Выйти из комнаты'}</button>
      </section>

  if (expired) return <section className="room-lobby">
    <h1>Комната больше недоступна</h1>
    <p>Срок комнаты истёк или она больше не существует. Локальные черновики не удалены.</p>
    {draftRecovery}
    {readSavedRoomDraft(id,view?.lots) && <section aria-label="Сохранённый черновик">
      <p>Ваши сохранённые оценки можно скачать на это устройство, но отправить их в закрытую комнату нельзя.</p>
      <SavedRoomDraftDownload id={id} lots={view?.lots} />
    </section>}
    <button type="button" className="btn" disabled={draftPending || busy} onClick={onBack}>Вернуться к каппингам</button>
  </section>
  // A prior terminal snapshot left a validated guest marker. Recover the
  // local card while the server is unreachable, without inferring results
  // or preventing the existing online snapshot from taking over.
  if (localUnsubmitted) return <section className="room-lobby">
    <h1>Карточка не отправлена</h1>
    <p>Комната завершена без вашей оценки. Отправить её уже нельзя.</p>
    {readSavedRoomDraft(id) ? <section aria-label="Сохранённый черновик">
      <p>Можно скачать свою локальную карточку без подключения.</p>
      <SavedRoomDraftDownload id={id} />
    </section> : <p>Не удалось прочитать собственный черновик. Исходные данные не изменены.</p>}
    <button type="button" className="btn" disabled={draftPending || busy} onClick={onBack}>Вернуться к каппингам</button>
  </section>
  const activeStage = view?.phase === 'running' && !closed && stage !== undefined
  const showBallot = view?.joinedAsParticipant && view.phase === 'running' && !showResults && draft && (hasFields || view.submitted)
  return <section className="room-lobby" data-active-stage={activeStage} data-inviting={Boolean(view?.progress && view.phase === 'waiting' && !closed)}>
    <button className="back" disabled={draftPending || archiveStatus === 'saving' || busy} onClick={onBack}>← Каппинг</button>
    <h1 className={view?.phase === 'running' ? 'room-title-compact' : undefined}>{view?.progress && view.phase === 'waiting' && !closed && view.joined < 2 ? 'Пригласить участников' : 'Комната каппинга'}</h1>
    {view && <div className="room-context">
      <p className="small room-method"><strong>{view.progress ? (view.joinedAsParticipant ? 'Ведущий и дегустатор' : 'Ведущий') : 'Участник'}</strong> · {view.method === 'sca-103-2024' ? 'CVA‑103' : 'CVA‑104'}</p>
      <p className="room-roster">Дегустаторы: {view.joined} из {view.target}</p>
      {!closed && view.joinedAsParticipant && normalizeParticipantName(view.ownParticipantName) && <p className="small room-own-name" title={view.ownParticipantName}>Вы: {view.ownParticipantName}</p>}
    </div>}
    {!view && !connectionNotice && <p>Открываем комнату…</p>}
    {view && <>
      {view.phase === 'waiting' && !closed && <div className="room-primary-action">
        {view.progress ? <RoomInvitation invite={invite} descriptive={view.method === 'sca-103-2024'} ready={view.joined >= 2}>
          <button type="button" className={view.joined < 2 ? 'btn secondary' : 'btn'} disabled={busy || view.joined < 2} onClick={() => {
            if (view.joined === view.target) { void act('start'); return }
            if (window.confirm(`Начать с теми, кто уже в комнате (${view.joined} из ${view.target})? После старта подключиться нельзя.`))
              void act('start',false,view.joined)
          }}>Начать каппинг</button>
          <p className="small room-start-status">{view.joined < 2 ? 'Для старта нужны два дегустатора.' : view.joined < view.target ? 'Можно начать с теми, кто уже здесь.' : 'Все в сборе.'}</p>
        </RoomInvitation> : view.joinedAsParticipant ? <p role="status">Вы в комнате. Ожидаем ведущего.</p>
          : canJoin === true ? <RoomNameForm label="Войти участником" busy={busy} onJoin={name=>void act('join',false,undefined,undefined,name)} />
          : <p role="status">{canJoin === false ? 'Совместный режим пока недоступен.' : 'Проверяем доступ к комнате…'}</p>}
      </div>}
      {!showResults && (view.phase === 'waiting' || closed
        ? <ol className="room-lots" aria-label="Лоты комнаты">{view.lots.map(name => <li key={name}>{name}</li>)}</ol>
        : (view.lots.length > 1 || !showBallot) && <details className="room-roster-details">
            <summary>Лоты · {view.lots.length}</summary>
            <ol className="room-lots" aria-label="Лоты комнаты">{view.lots.map(name => <li key={name}>{name}</li>)}</ol>
          </details>)}
      {view.progress && view.phase === 'waiting' && !closed && !view.joinedAsParticipant &&
        (view.joined < view.target ? <RoomNameForm label="Я тоже оцениваю кофе" busy={busy} onJoin={name=>void act('join-host',false,undefined,undefined,name)} /> : <p className="small">Все места дегустаторов заняты.</p>)}
      {view.ownNameMissing && !closed && <RoomNameForm label="Сохранить имя" busy={busy}
        onJoin={name=>void act(view.progress ? 'join-host' : 'join',false,undefined,undefined,name)} />}
      {view.progress && !closed && <details>
        <summary>Управление комнатой</summary>
        <button type="button" className="btn secondary" disabled={busy} onClick={() => {
          if (window.confirm('Отменить каппинг для всех? Итоги не будут раскрыты. Локальные черновики останутся на устройствах.'))
            void act('cancel')
        }}>Отменить каппинг</button>
      </details>}
      {!showResults && finishBlock}
      {hasResults && <div role="group" aria-label="Экран комнаты">
        <button type="button" className={'chip' + (!showResults ? ' on' : '')} aria-pressed={!showResults}
          onClick={() => setPanel('stages')}>К этапам</button>
        <button type="button" className={'chip' + (showResults ? ' on' : '')} aria-pressed={showResults}
          onClick={() => setPanel('results')}>Результаты</button>
      </div>}
      {view.clock && !showResults && <section className="room-stage" aria-label="Общий таймер">
        {closed && !view.cancelled && <p>Каппинг завершён. Оценки больше не меняются.</p>}
        {closed && !view.cancelled && !hasResults && view.joinedAsParticipant && <p>Ваша карточка не была отправлена до завершения.</p>}
        <div className="room-stage-heading">
          {stage !== undefined && !closed && <p className="small room-step-count">Этап {stage+1} из 7</p>}
          <h2 ref={stageHeading} tabIndex={-1}>{view.clock.current.label}</h2>
        </div>
        <RoomStageTimer clock={view.clock} receivedAt={snapshot!.receivedAt} stopped={closed}
          canControl={Boolean(view.progress)} busy={busy} nextBlocked={waitingForParticipants} onAdvance={() => void act('advance')}
          onPause={() => void act(view.clock?.paused ? 'resume' : 'pause')}
          canPrevious={view.canPrevious === true} onPrevious={() => {
            if (window.confirm('Вернуться на предыдущий этап? Таймер этапа начнётся заново; фактическое время заваривания не возвращается. Готовность сбросится, оценки сохранятся.')) void act('previous')
          }} />
        {stageHint && <p>{stageHint}</p>}
        {view.clock.next && !closed && <p className="small room-next-hint">Далее: {view.clock.next.label}</p>}
        {closed && stage !== undefined && <details>
          <summary>Пройденные этапы</summary>
          <ol>{['Сухой аромат','Заливка и аромат настоя','Разрушение корки и снятие остатков','Остывание',
            'Дегустация · первый проход','Дегустация · второй проход','Дегустация · третий проход'].slice(0,stage+1)
            .map(label => <li key={label}>{label}</li>)}</ol>
        </details>}
      </section>}
      {readiness?.people && !closed && <section className="room-progress" aria-label="Готовность участников">
        <p role="status">Готовы к следующему проходу: {readiness.ready} из {view.target}</p>
        <ul>{readiness.people.map(person => <li key={person.number}>Участник {person.number}{person.number === readiness.ownNumber && ' (вы)'}: {person.ready ? 'готов' : 'ещё оценивает'}</li>)}</ul>
        {waitingForParticipants && <button type="button" className="btn secondary" disabled={busy || Boolean(view.clock?.paused)}
          onClick={() => {
            if (window.confirm(`Продолжить без готовности всех участников? Готовы ${readiness.ready} из ${view.target}.`))
              void act('advance',true,undefined,readiness.ready)
          }}>Продолжить без всех</button>}
      </section>}
      {view.progress && view.phase === 'running' && !closed && !readiness && (stage === undefined || stage === 6) && <section className="room-progress" aria-label="Финальные карточки">
        <p>Финальные карточки: {view.progress.submitted} из {view.target}</p>
        {view.progress.submitted !== view.target && <p className="small">Каждый дегустатор должен отправить свою итоговую карточку. Заполненный раздел ещё не отправка.</p>}
        <ul>{view.progress.people.map(person => <li key={person.number}>Участник {person.number}: {person.submitted ? 'отправил' : 'ещё не отправил'}</li>)}</ul>
        <button type="button" className="btn" disabled={busy || view.progress.submitted !== view.target} onClick={() => void act('reveal')}>Открыть результаты</button>
        {view.progress.submitted >= (view.method === 'sca-104-2024' ? 1 : 2) && view.progress.submitted < view.target &&
          <button type="button" className="btn secondary" disabled={busy} onClick={() => {
            const warning = view.progress?.submitted === 1
              ? ' В итогах каждого лота будет оценка одного дегустатора, без сравнения.' : ''
            if (window.confirm('Завершить комнату без оставшихся карточек? После раскрытия дослать оценки нельзя.' + warning))
              void act('reveal',true)
          }}>Завершить без оставшихся оценок</button>}
      </section>}
      {view.joinedAsParticipant && !closed && !view.submitted && (stage === 1 || stage === 2) &&
        <p className="small room-aroma-hint">Одна оценка настоя: после заливки и уточнение при разрушении корки.</p>}
      {view.joinedAsParticipant && view.phase === 'running' && !showResults && !draft && (hasFields || view.submitted) &&
        <button type="button" className="btn" onClick={() => startDraft(view)}>Открыть мою карточку</button>}
      {view.joinedAsParticipant && view.phase === 'running' && !showResults && !view.submitted && !closed && !hasFields &&
        <p className="small">Дождитесь следующего этапа. Уже внесённые оценки сохранены.</p>}
      {showBallot && draft && <>
        {view.submitted && <p className="small">Локальная копия карточки. Если оценки отправлены из другой вкладки, значения могут различаться. Принятая сервером карточка уже не меняется.</p>}
        {!view.submitted && !closed && reviewAffective && <p className="small">Перед отправкой проверьте все восемь оценок каждого лота. Пропущенные можно заполнить здесь.</p>}
        {view.method === 'sca-103-2024' && !view.submitted && !closed && stage !== undefined && canSubmit && <div role="group" aria-label="Дозаполнить ранние оценки">
          <button type="button" className="chip" aria-pressed={correction === 0} onClick={() => setEarlier(correction === 0 ? undefined : 0)}>
            Сухой аромат
          </button>
          <button type="button" className="chip" aria-pressed={correction === 2} onClick={() => setEarlier(correction === 2 ? undefined : 2)}>
            Аромат напитка
          </button>
        </div>}
        {!view.submitted && !closed && canSubmit && correction !== undefined && <div className="room-next-hint">
          <p className="small" role="status">Итоговая карточка: заполнено {draft.length - submitGaps.length} из {draft.length} лотов. Сейчас вы уточняете ранний раздел.</p>
          <button type="button" className="btn secondary" onClick={() => {
            setEarlier(undefined)
            requestAnimationFrame(() => finalReviewHeading.current?.focus())
          }}>Вернуться к итоговым оценкам</button>
        </div>}
        <div ref={ballotBox} style={{display:'contents'}}>
        <RoomCvaBallot method={view.method} lots={draft} selectedId={selectedLot} onSelect={selectLot} affectiveFields={view.method === 'sca-104-2024' && !view.submitted && !closed ? affectiveFields : undefined}
          descriptiveIndices={view.method === 'sca-103-2024' && !view.submitted && !closed ? fields?.indices.filter(i => i < 7) : undefined}
          descriptiveFinal={fields?.showReview} disabled={busy || draftFailed || Boolean(view.submitted || closed || readiness?.ownReady)} onChange={update} />
        </div>
        {readiness && !view.submitted && !closed && <>
          {readiness.ownNumber && !readiness.people && <p className="small">Вы — участник {readiness.ownNumber}.</p>}
          {message && <p role="status">{message}</p>}
          {readiness.ownReady && <p role="status">Вы готовы. Ожидаем следующий проход.</p>}
          <button type="button" className="btn" disabled={busy || draftPending || (draftFailed && !readiness.ownReady)} onClick={() => void act('ready',!readiness.ownReady)}>
            {readiness.ownReady ? 'Вернуться к оценке' : 'Готов к следующему проходу'}
          </button>
        </>}
        {!view.submitted && !closed && canSubmit && correction === undefined && <>
          <h3 ref={finalReviewHeading} tabIndex={-1}>Отправка итоговой карточки</h3>
          {submitGaps.length > 0 && <div className="room-next-hint" id={submitHintId}>
            <p className="small">Заполните пропущенные поля перед отправкой:</p>
            {submitGaps.map(card => <button key={card.id} type="button" className="chip"
              disabled={busy || draftFailed} onClick={() => jumpToGap(card)}>{card.name} · {missing(card).label}</button>)}
          </div>}
          <button type="button" className="btn" aria-describedby={submitGaps.length ? submitHintId : undefined}
            disabled={busy || draftPending || draftFailed || submitGaps.length > 0}
            onClick={() => void act('submit')}>Отправить оценки</button>
        </>}
      </>}
      {draftRecovery}
      {view.submitted && !closed && <p>Оценки приняты. Ждём раскрытия ведущим.</p>}
      {/* The outcome leads; who took part, what to discuss and the share actions follow. */}
      {view.descriptiveResults && showResults && <section aria-label="Итоги сессии">
        <h2 className="room-results-heading" ref={resultsHeading} tabIndex={-1}>Описание по лотам</h2>
        {view.descriptiveResults.map(lot => <section className="room-result-lot" key={lot.name}>
          <h3>{lot.name} · карточек {roomLotCardCount(view.joined,lot.count)}</h3>
          <DescriptiveDiscussion lot={lot} />
          <h4>Средняя интенсивность (0–15)</h4>
          <ul className="room-result-intensities" aria-label="Средняя интенсивность">{lot.intensity.map(value =>
            <li key={value.section}>{value.section}: {value.mean?.toLocaleString('ru-RU',{maximumFractionDigits:1}) ?? 'нет данных'} · ответов {value.count}</li>)}</ul>
          {lot.tags.map(group => <section key={group.title}>
            <h4>{group.title}</h4>
            <p>Проверили группу: {group.denominator}</p>
            {group.frequencies.length ? <ul>{group.frequencies.map(tag =>
              <li key={tag.label}>{tag.label}: {tag.count} из {group.denominator}</li>)}</ul> : <p>{group.denominator ? 'Дескрипторы не выбраны' : 'Нет данных'}</p>}
          </section>)}
        </section>)}
        <RoomResultsParticipation view={view} />
        <RoomResultsShare view={view} />
      </section>}
      {view.results && showResults && <section aria-label="Итоги сессии">
        <h2 className="room-results-heading" ref={resultsHeading} tabIndex={-1}>Итоги по лотам</h2>
        <ul className="room-result-lots">{view.results.map(result => <li key={result.name}>
          <article className="room-result-score">
            <h3 className="room-result-name">{result.name}:</h3>{' '}
            <p className="room-result-reading">Средняя оценка <strong className="room-result-mean" data-known={result.mean !== null && result.mean !== undefined}>{result.mean?.toLocaleString('ru-RU') ?? 'нет данных'}</strong></p>{' '}
            <p className="room-result-meta">карточек {roomLotCardCount(view.joined,result.count)} · разброс <strong>{result.spread?.toLocaleString('ru-RU') ?? 'нет данных'}</strong></p>
          </article>
        </li>)}</ul>
        <AffectiveDiscussion results={view.results} />
        <RoomResultsParticipation view={view} />
        <RoomResultsShare view={view} />
      </section>}
      {showResults && finishBlock}
    </>}
    {message && !readyBlock && <p role="status">{message}</p>}
  </section>
}

export function RoomEntry({id,onBack}:{id:string;onBack:()=>void}) {
  // A saved key only opens the recovery screen; the server's
  // joinedAsParticipant decides participation, and availability gates joining.
  const [hosted] = useState(() => activeHostedRooms().some(room => room.id === id))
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
