import { type ReactNode, Fragment, useEffect, useId, useRef, useState } from 'react'
import { AIError, loadAIConfig, recognizePackageLabel } from './ai/client'
import { prepareLabelImage } from './ai/image'
import { BEAN_PROCESSES } from './beans/processLabel'
import { VarietalOptions } from './beans/VarietalOptions'
import { BeanElevationField } from './beans/BeanElevationField'
import { formatBeanElevation, parseBeanElevation } from './beans/beanFacts'
import { EMPTY_PACKAGE_LABEL, hasPackageLabel, type PackageLabel } from './ai/packageLabel'
import { localLabelFields } from './ai/localLabelText'
import './firstBag.css'

const labelTargets = {
  name: { title: 'Название зерна', maxLength: 120 },
  origin: { title: 'Страна или регион', maxLength: 160 },
  variety: { title: 'Разновидность', maxLength: 140 },
}
type LabelTarget = keyof typeof labelTargets
const labelTargetKeys = Object.keys(labelTargets) as LabelTarget[]

const scanErrors = {
  limit_user: 'Личный бесплатный лимит распознавания исчерпан. Попробуй завтра или введи зерно вручную.',
  limit_global: 'Общий бесплатный лимит распознавания исчерпан. Попробуй завтра или введи зерно вручную.',
  busy: 'Сервис распознавания не ответил. Попробуй чуть позже или введи зерно вручную.',
  unavailable: 'Сервис распознавания сейчас недоступен. Фото сохранено на этом экране.',
  network: 'Нет связи с сервисом. Проверь интернет или введи зерно вручную.',
  bad: 'Не удалось прочитать этикетку. Можно переснять её или ввести зерно вручную.',
}

export function FirstBagEntry({ onConfirm }: {
  onConfirm: (label: PackageLabel) => Promise<boolean>
}) {
  const titleId = useId()
  const capture = useRef<HTMLInputElement>(null)
  const gallery = useRef<HTMLInputElement>(null)
  const nameInput = useRef<HTMLInputElement | HTMLTextAreaElement>(null)
  const labelSummary = useRef<HTMLElement>(null)
  const targetSelect = useRef<HTMLSelectElement>(null)
  const heightInput = useRef<HTMLInputElement>(null)
  const cameraButton = useRef<HTMLButtonElement>(null)
  const photoCaption = useRef<HTMLElement>(null)
  const generation = useRef(0)
  const localRun = useRef<AbortController | null>(null)
  const returnFocus = useRef(false)
  const [photo, setPhoto] = useState<{ file: File; url: string } | null>(null)
  const [previewFailed, setPreviewFailed] = useState(false)
  const file = photo?.file
  const [elevationText, setElevationText] = useState('')
  const [heightTouched, setHeightTouched] = useState(false)
  // Keep the initial scan separate so typing or clearing a value never moves a focused field.
  const [form, setForm] = useState<false | 'manual' | PackageLabel>(false)
  const scan = form && form !== 'manual' ? form : null
  const extra = useRef<HTMLDetailsElement>(null)
  const [label, setLabel] = useState<PackageLabel>(EMPTY_PACKAGE_LABEL)
  const [busy, setBusy] = useState<'cloud' | 'local' | false>(false)
  const [localText, setLocalText] = useState('')
  const [target, setTarget] = useState<LabelTarget>('name')
  const [lastInsertion, setLastInsertion] = useState<{ target: LabelTarget; previous: string } | null>(null)
  const [labelFeedback, setLabelFeedback] = useState('')
  const [showRawText, setShowRawText] = useState(false)
  const [saving, setSaving] = useState(false)
  const [status, setStatus] = useState('')
  useEffect(() => () => { generation.current++; localRun.current?.abort() }, [])
  useEffect(() => () => { if (photo) URL.revokeObjectURL(photo.url) }, [photo])
  useEffect(() => {
    if (form) {
      (labelSummary.current ?? nameInput.current)?.focus()
      if (scan) nameInput.current?.closest('section')?.scrollIntoView({ block: 'start' })
    } else if (file) photoCaption.current?.focus()
    else if (returnFocus.current) {
      returnFocus.current = false
      cameraButton.current?.focus()
    }
  }, [form, file, scan])

  const reset = (focus = true) => {
    generation.current++
    localRun.current?.abort()
    setLocalText('')
    setTarget('name')
    setLastInsertion(null)
    setLabelFeedback('')
    setShowRawText(false)
    setPhoto(null)
    setPreviewFailed(false)
    setForm(false)
    setLabel(EMPTY_PACKAGE_LABEL)
    setElevationText('')
    setHeightTouched(false)
    setBusy(false)
    setStatus('')
    returnFocus.current = focus
  }
  const manual = () => {
    reset(false)
    setLocalText(localText)
    setForm('manual')
  }
  const select = (next?: File) => {
    if (!next) return
    reset(false)
    setPhoto({ file: next, url: URL.createObjectURL(next) })
  }
  const recognize = async () => {
    if (!file || busy) return
    const request = ++generation.current
    setBusy('cloud')
    setStatus('')
    try {
      const image = await prepareLabelImage(file).catch(() => null)
      if (request !== generation.current) return
      if (!image) {
        setStatus('Не удалось открыть это фото. Пересними этикетку или выбери JPEG из галереи.')
        return
      }
      const result = await recognizePackageLabel(loadAIConfig(), image)
      if (request !== generation.current) return
      if (!hasPackageLabel(result)) {
        setStatus('Этикетка не прочиталась. Пересними её крупнее или введи зерно вручную.')
        return
      }
      setLocalText('')
      setLabel(result)
      setElevationText(formatBeanElevation(result.elevationM))
      setStatus('Проверьте данные с этикетки.')
      setPhoto(null)
      setForm(result)
    } catch (error) {
      if (request !== generation.current) return
      setStatus(error instanceof AIError ? scanErrors[error.kind] : scanErrors.busy)
    } finally {
      if (request === generation.current) setBusy(false)
    }
  }
  const recognizeLocally = async () => {
    if (!file || busy) return
    const request = ++generation.current
    const controller = new AbortController()
    localRun.current = controller
    setBusy('local')
    setStatus('')
    try {
      const jpeg = await prepareLabelImage(file)
      if (request !== generation.current) return
      const { readLabelOnDevice } = await import('./ai/localLabelOcr')
      const text = await readLabelOnDevice(jpeg, controller.signal)
      if (request !== generation.current) return
      if ((text.match(/\p{L}/gu)?.length ?? 0) < 8) {
        setStatus('Локально прочитать этикетку не получилось. Пересними её крупнее или введи зерно вручную.')
        return
      }
      const fields = localLabelFields(text)
      setLocalText(text)
      if (!hasPackageLabel(fields)) {
        setStatus('Не удалось заполнить поля. Можно сверить прочитанное, переснять этикетку или ввести зерно вручную.')
        return
      }
      setLabel(fields)
      setElevationText(formatBeanElevation(fields.elevationM))
      setStatus('Текст прочитан на устройстве. Проверь поля перед сохранением.')
      setPhoto(null)
      setForm(fields)
    } catch {
      if (request !== generation.current) return
      setStatus('Локальное чтение недоступно. Для первой загрузки нужен интернет. Можно переснять или ввести зерно вручную.')
    } finally {
      if (request === generation.current) {
        localRun.current = null
        setBusy(false)
      }
    }
  }
  const update = (patch: Partial<PackageLabel>) => setLabel(old => ({ ...old, ...patch }))
  const editLabelField = (field: LabelTarget, value: string) => {
    if (lastInsertion?.target === field) {
      setLastInsertion(null)
      setLabelFeedback('')
    }
    update({ [field]: value })
  }
  const insertLabelLine = (line: string) => {
    const previous = label[target] ?? ''
    const trimmed = previous.trimEnd()
    const { title, maxLength } = labelTargets[target]
    if (trimmed === line || (target === 'name' && trimmed.endsWith(' ' + line))) {
      setLabelFeedback(`Строка уже есть в поле «${title}».`)
      return
    }
    const next = target === 'name' && trimmed ? `${trimmed} ${line}` : line
    if (next.length > maxLength) {
      setLabelFeedback(`Строка не поместится в поле «${title}».`)
      return
    }
    if (target === 'name') nameInput.current?.setCustomValidity('')
    if (scan && target !== 'name' && !scan[target] && extra.current) extra.current.open = true
    update({ [target]: next })
    setLastInsertion({ target, previous })
    setLabelFeedback(`«${line}» ${target === 'name' || !previous ? 'добавлено' : 'вставлено вместо прежнего значения'} в поле «${title}».`)
  }
  const undoLabelInsertion = () => {
    if (!lastInsertion) return
    update({ [lastInsertion.target]: lastInsertion.previous })
    setLabelFeedback(`Вставка в поле «${labelTargets[lastInsertion.target].title}» отменена.`)
    setLastInsertion(null)
    targetSelect.current?.focus()
  }
  const copyLabelText = async () => {
    try {
      await navigator.clipboard.writeText(localText)
      setLabelFeedback('Текст с этикетки скопирован.')
    } catch {
      setShowRawText(true)
      setLabelFeedback('Копирование недоступно. Текст ниже можно выделить вручную.')
    }
  }
  const labelText = localText && <details className="first-bag-label-text">
    <summary ref={form ? labelSummary : undefined}>Текст с этикетки</summary>
    {form && <div className="first-bag-fields">
      <label htmlFor={titleId + '-label-target'}>Куда вставить строку</label>
      <select id={titleId + '-label-target'} ref={targetSelect} value={target} onChange={e => setTarget(e.target.value as LabelTarget)}>
        {labelTargetKeys.map(key => <option key={key} value={key}>{labelTargets[key].title}</option>)}
      </select>
      <p className="small">{target === 'name' ? 'Нажимай строки по порядку, чтобы собрать название.' : 'Нажми строку, чтобы заменить значение поля.'}</p>
      <div className="first-bag-actions">
        <button type="button" className="btn secondary" onClick={() => void copyLabelText()}>Скопировать весь текст</button>
        {lastInsertion && <button type="button" className="btn secondary" onClick={undoLabelInsertion}>Отменить вставку</button>}
      </div>
      <p className="small" role="status">{labelFeedback}</p>
      <ul className="first-bag-label-lines" role="list">
        {[...new Set(localText.split(/\r?\n/).map(line => line.trim()).filter(Boolean))].map(line => <li key={line}>
          <button type="button" className="btn secondary"
            aria-label={`${line}: ${target === 'name' ? 'добавить' : 'вставить'} в поле «${labelTargets[target].title}»`}
            onClick={() => insertLabelLine(line)}>{line}</button>
        </li>)}
      </ul>
    </div>}
    {(!form || showRawText) && <p className="first-bag-label-raw">{localText}</p>}
  </details>
  const elevationM = parseBeanElevation(elevationText)
  const badElevation = Boolean(elevationText.trim() && !elevationM)

  const fields = {
    origin: <label>Страна или регион<input value={label.origin} maxLength={labelTargets.origin.maxLength} onChange={e => editLabelField('origin', e.target.value)} /></label>,
    process: <label>Обработка<select value={label.process ?? ''} onChange={e => update({ process: e.target.value as PackageLabel['process'] || undefined })}>
      <option value="">Не указана</option>
      {BEAN_PROCESSES.map(([key, text]) => <option key={key} value={key}>{text}</option>)}
    </select></label>,
    variety: <>
      <label>Разновидность
        <input value={label.variety ?? ''} maxLength={labelTargets.variety.maxLength} placeholder="Например, Bourbon"
          list={titleId + '-variety-options'} onChange={e => editLabelField('variety', e.target.value)} />
      </label>
      <VarietalOptions id={titleId + '-variety-options'} />
    </>,
    elevationM: <BeanElevationField inputRef={heightInput} value={elevationText} onChange={setElevationText} onBlur={() => setHeightTouched(true)} invalid={heightTouched && badElevation} />,
    roastLevel: <label>Обжарка<select value={label.roastLevel ?? ''} onChange={e => update({ roastLevel: e.target.value as PackageLabel['roastLevel'] || undefined })}>
      <option value="">Не указана</option><option value="light">Светлая</option><option value="medium">Средняя</option><option value="dark">Тёмная</option>
    </select></label>,
    roastDate: <label>Дата обжарки<input type="date" value={label.roastDate ?? ''} onChange={e => update({ roastDate: e.target.value || undefined })} /></label>,
    notes: <label>Заметки с пачки<textarea value={label.notes} maxLength={400} rows={2} onChange={e => update({ notes: e.target.value })} /></label>,
  }
  const NameField = scan ? 'textarea' : 'input'
  const visible: ReactNode[] = []
  const additional: ReactNode[] = []
  if (scan) {
    for (const key of Object.keys(fields) as (keyof typeof fields)[]) {
      const group = scan[key] ? visible : additional
      group.push(<Fragment key={key}>{fields[key]}</Fragment>)
    }
  }

  return <section className="card first-bag" aria-labelledby={titleId}>
    <h2 id={titleId}>Новая пачка кофе</h2>
    <input type="file" accept="image/*" capture="environment" hidden ref={capture}
      onChange={e => { select(e.currentTarget.files?.[0]); e.currentTarget.value = '' }} />
    <input type="file" accept="image/*" hidden ref={gallery}
      onChange={e => { select(e.currentTarget.files?.[0]); e.currentTarget.value = '' }} />
    {!form && !photo && <p className="small">Сними этикетку крупным планом. Вся пачка в кадре не нужна.</p>}
    {photo && <figure className="first-bag-photo">
      <figcaption tabIndex={-1} ref={photoCaption} className="small">
        Фото выбрано. Если мелкий текст не читается, пересними этикетку ближе.
      </figcaption>
      {!previewFailed && <img key={photo.url} src={photo.url} alt="Выбранное фото пачки"
        onError={() => setPreviewFailed(true)} />}
      {previewFailed && <p className="small" role="status">Не удалось показать фото. Можно переснять или выбрать другое.</p>}
    </figure>}
    {file && <div className="first-bag-fields">
      <p className="small">Уменьшенная копия уйдёт AI‑сервису только после нажатия «Распознать».</p>
      <button type="button" className="btn" aria-disabled={Boolean(busy)} onClick={() => void recognize()}>
        {busy === 'cloud' ? 'Читаю этикетку…' : status ? 'Повторить распознавание' : 'Распознать этикетку'}
      </button>
    </div>}
    {!form && <div className="first-bag-actions">
      <button ref={cameraButton} type="button" className={file ? "btn secondary" : "btn"} onClick={() => capture.current?.click()} disabled={Boolean(busy)}>
        {file ? 'Переснять' : 'Сфотографировать пачку'}
      </button>
      <button type="button" className="btn secondary" onClick={manual}>Ввести вручную</button>
      <button type="button" className="linkBtn first-bag-gallery" onClick={() => gallery.current?.click()} disabled={Boolean(busy)}>Выбрать фото из галереи</button>
    </div>}
    {file && <details>
      <summary>Прочитать без отправки фото</summary>
      <p className="small">Первый запуск загружает движок и словари. Фото остаётся на устройстве.</p>
      <button type="button" className="linkBtn" aria-disabled={Boolean(busy)} onClick={() => void recognizeLocally()}>
        {busy === 'local' ? 'Читаю на устройстве…' : 'Прочитать на устройстве'}
      </button>
    </details>}
    {status && <p role="status" id={titleId + '-status'} className="small">
      {scan && !label.name.trim() ? 'Допишите название зерна' : status}
    </p>}
    {file && labelText}
    {form && <form className={scan ? 'first-bag-fields first-bag-scan' : 'first-bag-fields'} aria-labelledby={titleId} onSubmit={async e => {
      e.preventDefault()
      setHeightTouched(true)
      if (saving) return
      if (!label.name.trim()) {
        nameInput.current?.setCustomValidity('Введи название зерна.')
        nameInput.current?.reportValidity()
        return
      }
      if (badElevation) {
        if (scan && !scan.elevationM && extra.current) extra.current.open = true
        heightInput.current?.focus()
        return
      }
      setSaving(true)
      if (!await onConfirm({ ...label, elevationM, name: label.name.trim(), origin: label.origin.trim(), notes: label.notes.trim() })) setSaving(false)
    }}>
      <label>Название зерна
        <NameField ref={(node: HTMLInputElement | HTMLTextAreaElement | null) => { nameInput.current = node }} rows={scan ? 1 : undefined}
          aria-describedby={scan ? titleId + '-status' : undefined} value={label.name} required maxLength={labelTargets.name.maxLength}
          onChange={e => { e.currentTarget.setCustomValidity(''); editLabelField('name', e.target.value.replace(/[\r\n]+/g, ' ')) }} />
      </label>
      {!scan && fields.origin}
      {labelText}
      {scan ? visible : <fieldset className="first-bag-fields first-bag-bean-facts">
        <legend>Характеристики зерна · необязательно</legend>
        {fields.process}{fields.variety}{fields.elevationM}
      </fieldset>}
      {(!scan || additional.length > 0) && <details ref={extra}>
        <summary>{scan ? 'Дополнить данные о зерне' : 'Обжарка и заметки'}</summary>
        <div className="first-bag-fields">
          {scan ? additional : <>{fields.roastLevel}{fields.roastDate}{fields.notes}</>}
        </div>
      </details>}
      <div className="first-bag-actions">
        <button type="submit" className="btn" disabled={saving}>Подтвердить зерно</button>
        <button type="button" className="btn secondary" disabled={saving} onClick={() => reset()}>Отмена</button>
      </div>
    </form>}
  </section>
}
