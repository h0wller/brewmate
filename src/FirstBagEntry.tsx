import { useEffect, useId, useRef, useState } from 'react'
import { AIError, loadAIConfig, recognizePackageLabel } from './ai/client'
import { prepareLabelImage } from './ai/image'
import { BEAN_PROCESSES } from './beans/processLabel'
import { BeanElevationField } from './beans/BeanElevationField'
import { formatBeanElevation, parseBeanElevation } from './beans/beanFacts'
import { EMPTY_PACKAGE_LABEL, hasPackageLabel, type PackageLabel } from './ai/packageLabel'
import { localLabelFields } from './ai/localLabelText'
import './firstBag.css'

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
  const nameInput = useRef<HTMLInputElement>(null)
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
  const [form, setForm] = useState(false)
  const [label, setLabel] = useState<PackageLabel>(EMPTY_PACKAGE_LABEL)
  const [busy, setBusy] = useState<'cloud' | 'local' | false>(false)
  const [localText, setLocalText] = useState('')
  const [saving, setSaving] = useState(false)
  const [status, setStatus] = useState('')
  useEffect(() => () => { generation.current++; localRun.current?.abort() }, [])
  useEffect(() => () => { if (photo) URL.revokeObjectURL(photo.url) }, [photo])
  useEffect(() => {
    if (form) nameInput.current?.focus()
    else if (file) photoCaption.current?.focus()
    else if (returnFocus.current) {
      returnFocus.current = false
      cameraButton.current?.focus()
    }
  }, [form, file])

  const reset = (focus = true) => {
    generation.current++
    localRun.current?.abort()
    setLocalText('')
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
    setForm(true)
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
      setStatus('Проверь, что прочиталось. Пустые поля можно оставить пустыми.')
      setPhoto(null)
      setForm(true)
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
      setForm(true)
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
  const elevationM = parseBeanElevation(elevationText)
  const badElevation = Boolean(elevationText.trim() && !elevationM)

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
    {status && <p role="status" className="small">{status}</p>}
    {file && localText && <details>
      <summary>Текст с этикетки</summary>
      <label htmlFor={titleId + "-ocr-text"}>Распознанный текст</label>
      <textarea id={titleId + "-ocr-text"} readOnly rows={3} value={localText} />
    </details>}
    {form && <form className="first-bag-fields" aria-labelledby={titleId} onSubmit={async e => {
      e.preventDefault()
      setHeightTouched(true)
      if (saving) return
      if (!label.name.trim()) {
        nameInput.current?.setCustomValidity('Введи название зерна.')
        nameInput.current?.reportValidity()
        return
      }
      if (badElevation) { heightInput.current?.focus(); return }
      setSaving(true)
      if (!await onConfirm({ ...label, elevationM, name: label.name.trim(), origin: label.origin.trim(), notes: label.notes.trim() })) setSaving(false)
    }}>
      <label>Название зерна<input ref={nameInput} value={label.name} required maxLength={120} onChange={e => { e.currentTarget.setCustomValidity(''); update({ name: e.target.value }) }} /></label>
      <label>Страна или регион<input value={label.origin} maxLength={160} onChange={e => update({ origin: e.target.value })} /></label>
      {localText && <details>
        <summary>Текст с этикетки</summary>
        <label htmlFor={titleId + "-ocr-text"}>Распознанный текст</label>
        <textarea id={titleId + "-ocr-text"} readOnly rows={3} value={localText} />
      </details>}
      <fieldset className="first-bag-fields first-bag-bean-facts">
        <legend>Характеристики зерна · необязательно</legend>
        <label>Обработка<select value={label.process ?? ''} onChange={e => update({ process: e.target.value as PackageLabel['process'] || undefined })}>
          <option value="">Не указана</option>
          {BEAN_PROCESSES.map(([key, text]) => <option key={key} value={key}>{text}</option>)}
        </select></label>
        <label>Разновидность<input value={label.variety ?? ''} maxLength={140} placeholder="Например, Bourbon" onChange={e => update({ variety: e.target.value })} /></label>
        <BeanElevationField inputRef={heightInput} value={elevationText} onChange={setElevationText} onBlur={() => setHeightTouched(true)} invalid={heightTouched && badElevation} />
      </fieldset>
      <details className="first-bag-fields">
        <summary>Обжарка и заметки{label.roastLevel ? ` · ${{ light: 'светлая', medium: 'средняя', dark: 'тёмная' }[label.roastLevel]}` : ''}{label.roastDate ? ` · ${label.roastDate}` : ''}</summary>
        <label>Обжарка<select value={label.roastLevel ?? ''} onChange={e => update({ roastLevel: e.target.value as PackageLabel['roastLevel'] || undefined })}>
          <option value="">Не указана</option><option value="light">Светлая</option><option value="medium">Средняя</option><option value="dark">Тёмная</option>
        </select></label>
        <label>Дата обжарки<input type="date" value={label.roastDate ?? ''} onChange={e => update({ roastDate: e.target.value || undefined })} /></label>
        <label>Заметки с пачки<textarea value={label.notes} maxLength={400} rows={2} onChange={e => update({ notes: e.target.value })} /></label>
      </details>
      <div className="first-bag-actions">
        <button type="submit" className="btn" disabled={saving}>Подтвердить зерно</button>
        <button type="button" className="btn secondary" disabled={saving} onClick={() => reset()}>Отмена</button>
      </div>
    </form>}
  </section>
}
