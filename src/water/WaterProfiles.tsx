import { useLayoutEffect, useRef, useState } from 'react'
import { registerDraftExitGuard } from '../useRoute'
import { uid } from '../storage'
import { Icon } from '../ui/shell/Icon'
import { parseAmount, readLocalWaterProfiles, saveWaterProfiles, volumeMixDiffers, massMixDiffers, type WaterProfile } from './profiles'
import { ConcentrateMixer } from './ConcentrateMixer'
import { ConcentrateBottles } from './ConcentrateBottles'
import { DosePicker } from './DosePicker'
import { MixSteps, MassMixSteps } from './MixInstruction'
import './water.css'

const calculatedSource = 'Расчёт из концентратов (не измерение)'

const amounts = [
  ['gh', 'Общая жёсткость GH', 'мг/л в пересчёте на CaCO₃', 'Показывает суммарное содержание ионов кальция и магния.'],
  ['alkalinity', 'Щёлочность', 'мг/л в пересчёте на CaCO₃', 'Способность воды нейтрализовать кислоту.'],
  ['tds', 'TDS', 'мг/л', 'Общее содержание растворённых веществ. По TDS нельзя определить жёсткость или щёлочность.'],
] as const

const massAmounts = [
  ['ghMgKg', 'Общая жёсткость GH', 'мг/кг в пересчёте на CaCO₃', 'По массе готовой воды, не по объёму.'],
  ['alkalinityMgKg', 'Щёлочность', 'мг/кг в пересчёте на CaCO₃', 'По массе готовой воды, не по объёму.'],
] as const

export function WaterProfiles({ onBack }: { onBack: () => void }) {
  const [stored, setStored] = useState(() => {
    try { return readLocalWaterProfiles() } catch { return null }
  })
  const profiles = stored?.profiles ?? null
  const mixUnavailable = stored?.mixUnavailable ?? []
  const [draft, setDraft] = useState<WaterProfile | null>(null)
  const [name, setName] = useState('')
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [bottleVersion, setBottleVersion] = useState(0)
  const [focusCalculatedHeading] = useState(() => (heading: HTMLHeadingElement | null) => heading?.focus())

  function open(profile: WaterProfile | null) {
    setDraft(profile)
    setName(profile?.name ?? '')
    setError('')
    setNotice('')
  }

  function commit(next: WaterProfile[], message: string) {
    if (!profiles) return
    try {
      saveWaterProfiles(profiles, next)
      setStored(previous => previous && {
        profiles: next,
        mixUnavailable: previous.mixUnavailable.filter(id =>
          next.some(profile => profile.id === id && profile.mix === undefined && profile.massMix === undefined)),
      })
      open(null)
      setNotice(message)
    } catch (e) {
      setError(e instanceof Error && !(e instanceof DOMException || e instanceof SyntaxError) ? e.message : 'Не удалось сохранить воду. Проверь доступ к хранилищу и свободное место.')
    }
  }

  const formFields = draft?.unit === 'mass' ? massAmounts : amounts
  const formRef = useRef<HTMLFormElement>(null)
  useLayoutEffect(() => {
    if (!draft) return
    return registerDraftExitGuard('water', () => {
      if (!formRef.current) return true
      // Read literal current inputs, including invalid/cleared uncontrolled values.
      // A new calculated profile is already a draft even before its name is set.
      const data = new FormData(formRef.current)
      const fields = draft.unit === 'mass' ? massAmounts : amounts
      const dirty = (!draft.id && draft.source === calculatedSource) ||
        data.get('name') !== draft.name || data.get('source') !== (draft.source ?? '') ||
        fields.some(([key]) => data.get(key) !== String(draft[key] ?? ''))
      return !dirty || window.confirm('Есть несохранённые изменения воды. Выйти без сохранения?')
    })
  }, [draft])

  return <div className="water-profiles">
    <button className="back" onClick={onBack}>← Лаборатория</button>
    <h1>Вода</h1>
    {!profiles ? <p role="alert">Не удалось прочитать профили воды. Данные не изменены.</p>
      : <>
      {draft && <form ref={formRef} onSubmit={event => {
        event.preventDefault()
        if (!name.trim()) { setError('Укажи название воды.'); return }
        const form = event.currentTarget
        const data = new FormData(form)
        const profile = { ...draft, id: draft.id || uid(), name: name.trim(), source: String(data.get('source')).trim() || undefined }
        for (const [key, label] of formFields) {
          const value = String(data.get(key))
          if (value === String(draft[key] ?? '')) continue
          try { profile[key] = parseAmount(value) } catch {
            setError(label + ' — введи число от нуля или оставь поле пустым.')
            const details = form.querySelector('details')
            if (details) details.open = true
            form.querySelector<HTMLInputElement>(`[name="${key}"]`)?.focus()
            return
          }
        }
        if (profile.unit === 'mass' && (profile.ghMgKg !== draft.ghMgKg || profile.alkalinityMgKg !== draft.alkalinityMgKg)) {
          delete profile.massMix
        }
        if (draft.mix && (profile.gh !== draft.gh || profile.alkalinity !== draft.alkalinity)) {
          if (!window.confirm('Состав воды изменился. Сохранить без рецепта смеси? Исходные данные чашек останутся без изменений.')) return
          delete profile.mix
        }
        commit(draft.id ? profiles.map(p => p.id === draft.id ? profile : p) : [profile, ...profiles], 'Профиль сохранён')
      }}>
        {!draft.id && draft.source === calculatedSource &&
          <h2 tabIndex={-1} ref={focusCalculatedHeading}>Профиль из расчёта</h2>}
        <label>Название воды
          <input name="name" required value={name} onChange={event => setName(event.target.value)} />
        </label>
        {!draft.id && <div className="water-choices">
          {['Бутилированная без газа', 'Из фильтра', 'Своя смесь'].map(title =>
            <button type="button" className="chip" key={title} aria-pressed={name === title}
              onClick={() => setName(title)}>{title}</button>)}
        </div>}
        {draft.id && !draft.mix && !draft.massMix && mixUnavailable.includes(draft.id) &&
          <p role="status">Инструкция смеси недоступна: сохранённые данные повреждены. Показатели воды профиля сохранены.</p>}
        {draft.mix && <section aria-label="Рецепт смеси">
          <h3>Рецепт смеси</h3>
          <p>Это исходная инструкция на момент расчёта, а не текущие значения бутылок. Изменение или удаление бутылки её не переписывает.</p>
          {volumeMixDiffers(draft) ? <>
            <p role="status">Рецепт смеси не соответствует указанному составу. Он сохранён справочно: не используй его для приготовления текущей воды.</p>
            <details><summary>Исходная инструкция (справочно)</summary><MixSteps mix={draft.mix} /></details>
          </> : <MixSteps mix={draft.mix} />}
        </section>}
        {draft.massMix && <section aria-label="Рецепт смеси по массе">
          <h3>Рецепт смеси по массе</h3>
          <p>Это исходная инструкция на момент расчёта. Граммы и мг/кг не приравнены к мл и мг/л.</p>
          {massMixDiffers(draft) ? <>
            <p role="status">Рецепт смеси не соответствует указанному составу. Он сохранён справочно: не используй его для приготовления текущей воды.</p>
            <details><summary>Исходная инструкция (справочно)</summary><MassMixSteps mix={draft.massMix} /></details>
          </> : <MassMixSteps mix={draft.massMix} />}
        </section>}
        <details open={formFields.some(([key]) => draft[key] !== undefined) || !!draft.source}>
          <summary>Состав</summary>
          <p>Заполни только известные значения. Пустое поле означает «неизвестно».</p>
          {formFields.map(([key, label, unit, hint]) => <div key={key}>
            <label>{label}, {unit}
              <input name={key} type="text" inputMode="decimal" aria-describedby={'water-' + key}
                defaultValue={draft[key] ?? ''} />
            </label>
            <p id={'water-' + key}>{hint}</p>
          </div>)}
          <label>Источник данных (необязательно)
            <input name="source" placeholder="Например, этикетка или тест" defaultValue={draft.source ?? ''} />
          </label>
        </details>
        {error && <p role="alert">{error}</p>}
        <button className="btn" type="submit">Сохранить</button>
        <button className="btn secondary" type="button" onClick={() => open(null)}>Отмена</button>
        {draft.id && <button className="btn danger" type="button" onClick={() => {
          if (window.confirm('Удалить профиль «' + draft.name + '»?')) {
            commit(profiles.filter(p => p.id !== draft.id), 'Профиль удалён')
          }
        }}>Удалить профиль</button>}
      </form>}
      <div hidden={!!draft}>
        <p>Профили хранятся на этом устройстве и входят в резервную копию.</p>
        <button className="btn" onClick={() => open({ id: '', name: '' })}>Добавить воду</button>
        <p role="status">{notice}</p>
        <details>
          <summary>Как выбрать воду</summary>
          <p>Начни с питьевой воды, которую легко взять снова. Для профиля хватит названия, например «Из фильтра дома». Если измерений нет, оставь состав пустым.</p>
          <p><strong>Общая жёсткость (GH)</strong> зависит в основном от количества растворённых ионов кальция и магния.</p>
          <p><strong>Щёлочность</strong> показывает, сколько кислоты может нейтрализовать вода. Оба показателя указывают в мг/л в пересчёте на CaCO₃.</p>
          <p><strong>TDS</strong> — общее количество растворённых веществ в мг/л. При одинаковом TDS в одной воде может быть больше кальция, в другой — натрия. Поэтому по одному TDS нельзя определить ни жёсткость, ни щёлочность.</p>
        </details>
        <details>
          <summary>Вода под зерно: старт эксперимента V60</summary>
          <p>BrewMate не подбирает воду по стране, высоте или сорту зерна: один и тот же лот по-разному раскрывается с обжаркой, помолом и рецептом, а наука пока не даёт универсального профиля. Начни с вашей базовой воды A в V60. Для Б измени только дозу одного буфера, остальное оставь прежним и долей до того же объёма. Запиши время пролива, кислотность, сладость, баланс и выбор «лучше A / Б / без разницы», пробуй вслепую и повтори в другой день с другим порядком. Один выбор — наблюдение; повторяющийся — ваш профиль для этого лота и метода.</p>
          <p>Когда данных недостаточно: базовая вода неизвестна, вторая чашка изменила не только буфер или пробы не повторялись. Тогда это только наблюдение за добавленным вкладом, а не вывод о воде для этого зерна.</p>
        </details>
        <ConcentrateBottles onChanged={() => setBottleVersion(version => version + 1)} />
        <DosePicker bottlesVersion={bottleVersion}
          onUseMix={({ gh, alkalinity }, mix) => open({ id: '', name: '', gh, alkalinity, source: calculatedSource, mix })}
          onUseMassMix={({ ghMgKg, alkalinityMgKg }, massMix) => open({ id: '', name: '', unit: 'mass', ghMgKg, alkalinityMgKg, source: calculatedSource, massMix })} />
        <ConcentrateMixer bottlesVersion={bottleVersion} onUseMix={({ gh, alkalinity }, mix) => open({ id: '', name: '', gh, alkalinity, source: calculatedSource, mix })} />
        {profiles.map(profile => {
          const fields = profile.unit === 'mass' ? massAmounts : amounts
          return <div className="card library-record" key={profile.id}>
            <button type="button" className="library-record-primary grow" onClick={() => open(profile)}>
              <span className="library-record-title">{profile.name}</span>
              <span className="meta">{[fields.filter(([key]) => profile[key] !== undefined)
                .map(([key, label, unit]) => (key === 'gh' || key === 'ghMgKg' ? 'GH' : label) + ' ' + profile[key] + ' ' + unit)
                .join(' · ') || 'Без измерений',
                mixUnavailable.includes(profile.id) ? 'рецепт смеси недоступен'
                  : profile.mix ? 'рецепт смеси' : profile.massMix ? 'рецепт смеси (по массе)' : undefined].filter(Boolean).join(' · ')}</span>
            </button>
            <Icon name="arrow" size={18} />
          </div>
        })}
      </div>
      </>}
  </div>
}
