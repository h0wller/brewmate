import { normalizeParticipantName, PARTICIPANT_NAME_MAX } from './participantName'
import { useEffect, useId, useState } from 'react'
import './cuppingStart.css'
import { navigate } from '../useRoute'
import { readRoomInvite } from './roomInvite'
import type { HostAuth, HostProvider } from './hostAuth'
import { HostSessionExpired, HostEntitlementRequired, RoomCreationError } from './roomClient'
import { discardHostOAuthReturn, hostOAuthArrival, hostProviderLabel, releaseHostOAuthArrival } from './hostOAuthReturn'
import { normalizeRoomRoster, type RoomMethod, type RoomRoster } from './roomWorkflow'

type CuppingMethod = RoomMethod | 'coe'

const methods: ReadonlyArray<{id: CuppingMethod; label: string}> = [
  { id: 'sca-103-2024', label: 'SCA-103 · Описание чашки' },
  { id: 'sca-104-2024', label: 'SCA-104 · Впечатление о качестве' },
  { id: 'sca-2004', label: 'Классический SCA' },
  { id: 'coe', label: 'CoE' },
]

// Shown once, for the chosen format only: what it records and what comes out of it.
// The wording follows the forms as BrewMate implements them, not a standard's claims.
const METHOD_HINT: Record<CuppingMethod, string> = {
  'sca-103-2024': 'Описание чашки: 7 шкал интенсивности 0–15 и сенсорные дескрипторы. Без балла качества.',
  'sca-104-2024': 'Впечатление о качестве: 8 шкал 1–9 и проверка пяти чашек. Итог считается по SCA-104.',
  'sca-2004': '7 оценок 6–10, три проверки пяти чашек и дефекты. Балл по локальной форме SCA 2004.',
  'coe': '9 оценок 0–10, однородность пяти чашек и дефекты. Локальная модель BrewMate.',
}

async function authFor(config: HostAuth) {
  return (await import('./hostAuth')).roomAuth(config)
}

export function CuppingStart({ hostAuth, onSolo, onCreateRoom, requiresOrganizerCode = false, groupMethods = ['sca-104-2024'], checkingRooms = false, onRetryRooms }: {
  hostAuth?: HostAuth
  onSolo: (method: CuppingMethod, action: HTMLButtonElement) => void
  /** Optional until an authenticated room transport is available. */
  onCreateRoom?: (setup: RoomRoster & {hostTastes?:boolean;participantName?:string}, organizerCode?:string, accessToken?:string) => Promise<void>
  requiresOrganizerCode?:boolean
  groupMethods?:readonly RoomMethod[]
  checkingRooms?:boolean
  onRetryRooms?:() => void
}) {
  const title = useId()
  const lotCount = useId()
  const roomForm = useId()
  const organizerHelp = useId()
  const hintId = useId()
  const [oauth] = useState(hostOAuthArrival)
  const [oauthReturning,setOAuthReturning] = useState(oauth?.waiting === true)
  const [inviteError,setInviteError] = useState('')
  const [method, selectMethod] = useState<CuppingMethod | null>(oauth?.method ?? null)
  const [together, setTogether] = useState(!!oauth?.method)
  const [creating, setCreating] = useState(false)
  const [lots, setLots] = useState(oauth?.draft?.lots ?? ['', ''])
  const [target, setTarget] = useState(oauth?.draft?.target ?? '2')
  const [error, setError] = useState(oauth?.message ?? '')
  const [code, setCode] = useState('')
  const [hostTastes,setHostTastes] = useState(oauth?.draft?.hostTastes ?? true)
  const [participantName,setParticipantName] = useState(oauth?.draft?.participantName ?? '')
  const roomMethod = method === 'sca-103-2024' || method === 'sca-104-2024' ? method : null
  const canCreate = Boolean(roomMethod && onCreateRoom && groupMethods.includes(roomMethod))

  const [useCode, setUseCode] = useState(false)
  const [account, setAccount] = useState<{id:string;label:string}>()
  const [signing, setSigning] = useState(oauth?.waiting === true)
  const [showLogin, setShowLogin] = useState(false)
  const [checkedProject,setCheckedProject] = useState<string>()
  const [retryProvider,setRetryProvider] = useState<HostProvider>()
  const withAccount = hostAuth && !useCode
  const needsCode = requiresOrganizerCode && !withAccount
  const authFirst = hostAuth?.selfServiceGoogle === true || hostAuth?.selfServiceTelegram === true
  const checkedAccount = checkedProject === hostAuth?.url ? account : undefined
  const waitingForAccount = authFirst && !!withAccount && checkedProject !== hostAuth?.url
  const setupLocked = authFirst && !!withAccount && (!checkedAccount || oauthReturning)
  const hasRoomDraft = !!oauth?.draft || lots.length !== 2 || lots.some(Boolean) || target !== '2' || !hostTastes || !!participantName
  const retainMessage = oauth?.draft ? 'Прежний черновик восстановлен только на этой странице.' : ''
  const recoveredWarning = oauth?.draft ? 'Прежний черновик восстановлен в памяти этой страницы. Если закрыть экран или перезагрузить страницу, его не будет.' : ''

  useEffect(() => {
    if (!hostAuth || !together) return
    let disposed = false
    let unsubscribe: (() => void) | undefined
    void import('./hostAuth').then(({roomAuth,hostAccount}) => {
      if (disposed) return
      const auth = roomAuth(hostAuth)
      const { data } = auth.onAuthStateChange((_event, session) => {
        setAccount(hostAccount(session?.user)); setCheckedProject(hostAuth.url)
      })
      unsubscribe = () => data.subscription.unsubscribe()
    }).catch(() => { if (!disposed) {setCheckedProject(hostAuth.url);setError('Вход недоступен. Можно использовать код ведущего.')} })
    return () => { disposed = true; unsubscribe?.() }
  }, [hostAuth, together])

  useEffect(() => {
    if (!oauthReturning || checkingRooms) return
    let disposed = false
    void (async()=>{
      const module=await import('./hostAuth')
      if (!hostAuth || !oauth?.provider || !module.hostProviderAvailable(hostAuth,oauth.provider)) {
        discardHostOAuthReturn()
        return {message:'Выбранный способ входа сейчас недоступен. '+retainMessage}
      }
      const signedIn=await module.finishRoomOAuth(hostAuth)
      return signedIn ? {signedIn} : {message:'Вход через '+hostProviderLabel(oauth.provider)+' не завершён. Попробуйте ещё раз. '+retainMessage}
    })().then(result=>{
      if (disposed) return
      if (result.signedIn) { setAccount(result.signedIn); setCheckedProject(hostAuth?.url); setError(oauth?.message ?? ''); setShowLogin(false) }
      else setError(result.message ?? 'Вход не завершён.')
    }).catch(()=>{if(!disposed) setError('Вход недоступен. Попробуйте ещё раз.')})
      .finally(()=>{if(!disposed){setSigning(false);setOAuthReturning(false)}})
    return ()=>{disposed=true}
  },[hostAuth,checkingRooms,oauthReturning,oauth?.provider,oauth?.message,retainMessage])

  // The host screen owns the restored state; don't reopen it after leaving this screen.
  useEffect(() => { if (!oauthReturning) releaseHostOAuthArrival() }, [oauthReturning])

  async function providerLogin(provider:HostProvider, restart=false) {
    if (!hostAuth || !roomMethod || signing) return
    if (hasRoomDraft && !restart) {setRetryProvider(provider);return}
    setRetryProvider(undefined)
    setSigning(true)
    setError('')
    try {
      const module=await import('./hostAuth')
      await module.beginRoomOAuth(hostAuth,provider,roomMethod)
    } catch {setError(`Не удалось открыть вход через ${provider === 'google' ? 'Google' : 'Telegram'}. Проверьте соединение и попробуйте снова.`);setSigning(false)}
  }

  async function login(form: HTMLFormElement) {
    if (!hostAuth || signing) return
    const data = new FormData(form)
    setSigning(true)
    setError('')
    try {
      const auth = await authFor(hostAuth)
      const result = await auth.signInWithPassword({
        email: String(data.get('email')).trim(), password: String(data.get('password')),
      })
      if (result.error || !result.data.session) {
        setError('Не удалось войти. Проверьте почту и пароль участника пилота.')
        return
      }
      setAccount((await import('./hostAuth')).hostAccount(result.data.session.user));setCheckedProject(hostAuth.url);setRetryProvider(undefined)
      setShowLogin(false)
    } catch { setError('Вход недоступен. Проверьте соединение и попробуйте снова.') }
    finally { setSigning(false) }
  }

  async function logout() {
    if (!hostAuth) return
    setSigning(true)
    setError('')
    try {
      const auth = await authFor(hostAuth)
      if ((await auth.signOut({scope:'local'})).error) throw new Error()
      setAccount(undefined);setRetryProvider(undefined)
    } catch { setError('Не удалось выйти. Проверьте соединение.') }
    finally { setSigning(false) }
  }

  async function create() {
    if (!roomMethod || !onCreateRoom || !canCreate || creating || setupLocked) return
    const setup = normalizeRoomRoster({ method: roomMethod, lots, target: Number(target) })
    if (!setup) { setError('Введите разные названия лотов и число дегустаторов от 2 до 24.'); return }
    if (needsCode && !/^[a-f0-9]{64}$/.test(code.trim())) { setError('Введите одноразовый код ведущего.'); return }
    const name = normalizeParticipantName(participantName)
    if (hostTastes && !name) { setError('Введите имя или псевдоним дегустатора.'); return }
    setCreating(true)
    setError('')
    try {
      let token: string | undefined
      if (hostAuth && withAccount) {
        const auth = await authFor(hostAuth)
        const { data, error } = await auth.getSession()
        if (error || !data.session || data.session.user.id !== account?.id) throw new HostSessionExpired()
        token = data.session.access_token
      }
      await onCreateRoom({...setup,hostTastes,...(hostTastes && name ? {participantName:name} : {})}, needsCode ? code.trim() : undefined, token)
      setCode('')
    } catch (failure) {
      if (failure instanceof HostSessionExpired) { setAccount(undefined); setShowLogin(!authFirst) }
      setError(failure instanceof HostEntitlementRequired && hostAuth?.selfServiceGoogle ?
        'У аккаунта нет действующего права создавать комнаты. Войдите через '+(hostAuth.selfServiceTelegram ? 'Google или Telegram' : 'Google')+' либо используйте допуск пилота.' : failure instanceof RoomCreationError ? failure.message :
        'Не удалось создать комнату. Проверьте соединение и попробуйте снова. Введённые данные сохранены на экране.')
    }
    finally { setCreating(false) }
  }

  const pilotCodeButton = requiresOrganizerCode && <button type="button" className="chip" onClick={() => {
    setUseCode(!useCode); setCode(''); setError(''); setShowLogin(false);setRetryProvider(undefined)
  }}>{useCode ? 'Использовать аккаунт' : 'Использовать одноразовый код'}</button>
  const pilotDisclosure = authFirst && withAccount && !showLogin && !oauthReturning && (!checkedAccount || requiresOrganizerCode)

  const accessPanel = hostAuth && <fieldset disabled={creating || signing}>
      <legend>Доступ ведущего</legend>
      {withAccount && <>
        <p className="small">{hostAuth.selfServiceTelegram ? 'Создайте комнату через Google или Telegram.' : hostAuth.selfServiceGoogle ? 'Создайте комнату через аккаунт Google.' : 'Только для ведущих пилота.'} Вход не включает синхронизацию журнала. Гости входят по QR без аккаунта.</p>
        {authFirst && setupLocked && <p className="small">Сначала войдите, затем заполните лоты и участников.</p>}
        {(authFirst ? checkedAccount : account) ? <>
          <p>Вход выполнен · {account?.label}</p>
          <button type="button" className="chip" onClick={() => void logout()}>Выйти</button>
        </> : oauthReturning ? <p role="status">Завершаем вход…</p> : waitingForAccount ? <p role="status">Проверяем вход…</p> : showLogin ? <form onSubmit={event => { event.preventDefault(); void login(event.currentTarget) }}>
          <p className="small">Только для ранее допущенных ведущих пилота. Это не регистрация.</p>
          <label>Почта ведущего<input name="email" type="email" autoComplete="username" required /></label>
          <label>Пароль<input name="password" type="password" autoComplete="current-password" required /></label>
          <button className="btn" type="submit">{signing ? 'Входим…' : 'Войти'}</button>
          <button type="button" className="chip" onClick={() => { setShowLogin(false); setError('') }}>Отмена</button>
        </form> : <>
          {hostAuth.selfServiceGoogle && <button type="button" className="btn" onClick={()=>void providerLogin('google')}>Войти через Google</button>}
          {hostAuth.selfServiceTelegram && <button type="button" className="btn" onClick={()=>void providerLogin('custom:telegram')}>Войти через Telegram</button>}
          {!authFirst && <button type="button" className="btn" onClick={() => {setShowLogin(true);setRetryProvider(undefined)}}>Войти как ведущий</button>}
        </>}
        {!checkedAccount && retryProvider && <div>
          <p>Чтобы снова войти через {hostProviderLabel(retryProvider)}, придётся заполнить данные комнаты заново после перехода. Сейчас черновик ещё здесь.</p>
          <button type="button" className="btn" onClick={()=>void providerLogin(retryProvider,true)}>Продолжить вход и заполнить заново</button>
          <button type="button" className="chip" onClick={()=>setRetryProvider(undefined)}>Оставить черновик</button>
        </div>}
      </>}
      {pilotDisclosure ? <details className="cp-invite">
        <summary>Допуск пилота</summary>
        <p className="small">Только если у вас уже есть приглашение или аккаунт пилота. Для обычного входа используйте Google{hostAuth.selfServiceTelegram ? ' или Telegram' : ''}.</p>
        {!checkedAccount && <button type="button" className="chip" onClick={() => {setShowLogin(true);setRetryProvider(undefined)}}>Войти с почтой и паролем пилота</button>}
        {pilotCodeButton}
      </details> : (!authFirst || useCode || showLogin) && pilotCodeButton}
    </fieldset>

  return <section className="bmux-lab-group cupping-start" aria-labelledby={title}>
    <h2 id={title}>Начать каппинг</h2>
    {(!together || !canCreate) && error && <p role="alert">{error}</p>}
    <details className="cp-invite">
      <summary>Вход по приглашению</summary>
      <form className="cp-invite-form" onSubmit={event => {
      event.preventDefault()
      if (creating || signing) return
      const id = readRoomInvite(location.origin, String(new FormData(event.currentTarget).get('room-invite') ?? ''))
      if (!id) { setInviteError('Вставьте полную ссылку на комнату BrewMate.'); return }
      setInviteError('')
      navigate({name:'cupping-room',id})
    }}>
      <fieldset disabled={creating || signing}>
      <label>Ссылка на комнату<input name="room-invite" type="text" required autoComplete="off"
        onChange={() => setInviteError('')} /></label>
      <button type="submit" className="cp-btn">Войти по приглашению</button>
      </fieldset>
      {inviteError && <p role="alert">{inviteError}</p>}
      </form>
    </details>
    <fieldset disabled={creating || signing}>
      <legend>1. Формат каппинга</legend>
      <div className="cp-methods">
        {methods.map(option => <label key={option.id} className="cupping-start-method">
          <input type="radio" name={title} value={option.id} checked={method === option.id}
            onChange={() => { selectMethod(option.id); setTogether(false); setError('');setRetryProvider(undefined);setCheckedProject(undefined) }} />
          <span>{option.label}</span>
        </label>)}
      </div>
      <p className="cp-start-footnote">SCA-103 и SCA-104 — методика CVA. <a href="https://sca.coffee/value-assessment/">Методика SCA</a></p>
    </fieldset>
    {method && <fieldset className="cupping-start-mode" disabled={creating || signing}>
      <legend>2. Как провести</legend>
      <p className="cp-method-hint" id={hintId}>{METHOD_HINT[method]}</p>
      <div className="cupping-start-actions">
        <button type="button" className="cp-btn cp-btn--primary" aria-describedby={hintId}
          onClick={event => { setError(''); setTogether(false); onSolo(method, event.currentTarget) }}>Самостоятельно</button>
        {canCreate && <button type="button" className="cp-btn" aria-expanded={together} aria-controls={together ? roomForm : undefined}
          onClick={() => { setError(''); setTogether(value => !value);setRetryProvider(undefined);setCheckedProject(undefined) }}>Настроить комнату</button>}
      </div>
      {!roomMethod ? <p className="small">Этот формат доступен для самостоятельного каппинга.</p> :
        !canCreate && <div>
          <p className="small" role="status">{checkingRooms ? 'Проверяем доступность комнат…' :
            onCreateRoom ? 'Комнаты для этого формата сейчас выключены. Самостоятельная оценка доступна.' :
              'Комнаты сейчас недоступны. Проверьте интернет или начните самостоятельно.'}</p>
          {!checkingRooms && onRetryRooms && <button type="button" className="cp-btn cp-btn--quiet" onClick={onRetryRooms}>Проверить ещё раз</button>}
        </div>}
    </fieldset>}
    {method && together && canCreate && <div id={roomForm}>
    {authFirst && accessPanel}
    {recoveredWarning && <p className="small">{recoveredWarning}</p>}
    {setupLocked && hasRoomDraft && <details>
      <summary>Текущий черновик комнаты</summary>
      <ul>{lots.map((lot,index)=><li key={index}>Лот {index+1}: {lot || 'не заполнен'}</li>)}</ul>
      <p>Дегустаторов: {target || 'не указано'}</p>
      <p>{hostTastes ? 'Вы тоже оцениваете кофе.' : 'Вы только ведёте сессию.'}</p>
      {hostTastes && participantName && <p>Имя или псевдоним: {participantName}</p>}
      <p>Скопируйте нужные данные перед повторным входом через внешний сервис.</p>
    </details>}
    {!setupLocked && <><form id={roomForm + '-setup'} onSubmit={event => { event.preventDefault(); void create() }}>
      <fieldset disabled={creating || signing}>
        <legend>3. Лоты и участники</legend>
        <div className="cupping-room-counts">
          <label>Число дегустаторов <input required name="scorers" type="number" min={2} max={24} value={target}
            onChange={event => { setTarget(event.target.value); setError('') }} /></label>
          <label htmlFor={lotCount}>Число лотов
            <select id={lotCount} name="lot-count" value={lots.length} onChange={event => {
              const count = Number(event.target.value)
              setLots(previous => Array.from({ length: count }, (_, i) => previous[i] ?? ''))
              setError('')
            }}>
              {Array.from({ length: 12 }, (_, i) => i + 1).map(count => <option key={count}>{count}</option>)}
            </select>
          </label>
        </div>
        {lots.map((lot, index) => <label key={index} style={{ display: 'block' }}>Лот {index + 1}
          <input required maxLength={80} name={'lot-' + (index + 1)} value={lot} onChange={event => {
            setLots(previous => previous.map((entry, i) => i === index ? event.target.value : entry))
            setError('')
          }} />
        </label>)}
        <p className="small">Это максимум. Начать можно, когда подключились хотя бы два дегустатора.</p>
        <label className="cupping-start-method"><input type="checkbox" name="host-tastes" checked={hostTastes}
          onChange={event => setHostTastes(event.target.checked)} /> Я тоже оцениваю кофе</label>
        <p className="small">{hostTastes
          ? 'Вы займёте одно место из указанного числа дегустаторов.'
          : 'Вы ведёте сессию, но не занимаете место дегустатора.'}</p>
        {hostTastes && <label>Имя или псевдоним
          <input required name="participant-name" autoComplete="off" maxLength={PARTICIPANT_NAME_MAX} pattern={String.raw`.*\S.*`} value={participantName} onChange={event => {setParticipantName(event.target.value);setError('')}} />
          <span className="small">До раскрытия имя видно только вам. После — ведущему и отправившим оценки. История с именами, экспорт без имён.</span>
        </label>}
      </fieldset>
      {needsCode && <fieldset disabled={creating || signing}>
        <legend>Доступ ведущего</legend>
        <label>Одноразовый код ведущего
          <input required name="organizer-code" type="password" autoComplete="off" maxLength={70}
            aria-describedby={organizerHelp} value={code}
            onChange={event => { setCode(event.target.value); setError('') }} />
        </label>
        <p id={organizerHelp} className="small">Код выдаёт администратор закрытого пилота. В приложении его пока не получить. Гостям этот код не нужен: после создания комнаты появится QR для входа.</p>
      </fieldset>}
    </form>
    {!authFirst && accessPanel}
      <button form={roomForm + '-setup'} type="submit" className="btn" disabled={creating || signing || oauthReturning || (!!withAccount && !account)}>{creating ? 'Создаём комнату…' : 'Создать комнату'}</button>
    </>}
      {error && <p role="alert">{error}</p>}
    </div>}
  </section>
}
