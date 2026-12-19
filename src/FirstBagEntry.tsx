import { useEffect, useId, useRef, useState } from 'react'
import { loadAIConfig, recognizePackageLabel } from './ai/client'
import { prepareLabelImage } from './ai/image'
import { beanProcessLabel } from './beans/processLabel'
import { EMPTY_PACKAGE_LABEL, hasPackageLabel, type PackageLabel } from './ai/packageLabel'
import './firstBag.css'

export function FirstBagEntry({ onConfirm }: {
  onConfirm: (label: PackageLabel) => Promise<boolean>
}) {
  const titleId = useId()
  const capture = useRef<HTMLInputElement>(null)
  const gallery = useRef<HTMLInputElement>(null)
  const nameInput = useRef<HTMLInputElement>(null)
  const cameraButton = useRef<HTMLButtonElement>(null)
  const recognizeButton = useRef<HTMLButtonElement>(null)
  const generation = useRef(0)
  const returnFocus = useRef(false)
  const [file, setFile] = useState<File | null>(null)
  const [form, setForm] = useState(false)
  const [label, setLabel] = useState<PackageLabel>(EMPTY_PACKAGE_LABEL)
  const [busy, setBusy] = useState(false)
  const [saving, setSaving] = useState(false)
  const [status, setStatus] = useState('')
  useEffect(() => () => { generation.current++ }, [])
  useEffect(() => {
    if (form) nameInput.current?.focus()
    else if (file) recognizeButton.current?.focus()
    else if (returnFocus.current) {
      returnFocus.current = false
      cameraButton.current?.focus()
    }
  }, [form, file])

  const reset = (focus = true) => {
    generation.current++
    setFile(null)
    setForm(false)
    setLabel(EMPTY_PACKAGE_LABEL)
    setBusy(false)
    setStatus('')
    returnFocus.current = focus
  }
  const manual = () => {
    reset(false)
    setForm(true)
  }
  const select = (next?: File) => {
    if (!next) return
    reset(false)
    setFile(next)
  }
  const recognize = async () => {
    if (!file || busy) return
    const request = ++generation.current
    setBusy(true)
    setStatus('')
    try {
      const image = await prepareLabelImage(file)
      if (request !== generation.current) return
      const result = await recognizePackageLabel(loadAIConfig(), image)
      if (request !== generation.current) return
      setLabel(result)
      setStatus(hasPackageLabel(result)
        ? 'Проверь, что прочиталось. Пустые поля можно оставить пустыми.'
        : 'Этикетка не прочиталась. Заполни то, что знаешь.')
    } catch {
      if (request !== generation.current) return
      setStatus('Не удалось распознать фото. Введи зерно вручную или попробуй другой снимок.')
    } finally {
      if (request === generation.current) {
        setBusy(false)
        setFile(null)
        setForm(true)
      }
    }
  }
  const update = (patch: Partial<PackageLabel>) => setLabel(old => ({ ...old, ...patch }))
  const secondaryFacts = [
    label.process ? beanProcessLabel(label.process) : '',
    label.roastLevel ? { light: 'светлая обжарка', medium: 'средняя обжарка', dark: 'тёмная обжарка' }[label.roastLevel] : '',
    label.roastDate ?? '',
  ].filter(Boolean)

  return <section className="card first-bag" aria-labelledby={titleId}>
    <h2 id={titleId}>Новая пачка кофе</h2>
    <input type="file" accept="image/*" capture="environment" hidden ref={capture}
      onChange={e => { select(e.currentTarget.files?.[0]); e.currentTarget.value = '' }} />
    <input type="file" accept="image/*" hidden ref={gallery}
      onChange={e => { select(e.currentTarget.files?.[0]); e.currentTarget.value = '' }} />
    {!form && !file && <p className="small">Можно прочитать этикетку с фото или ввести данные самому.</p>}
    {!form && <div className="first-bag-actions">
      <button ref={cameraButton} type="button" className="btn" onClick={() => capture.current?.click()} disabled={busy}>
        {file ? 'Переснять' : 'Сфотографировать пачку'}
      </button>
      <button type="button" className="btn secondary" onClick={manual}>Ввести вручную</button>
      <button type="button" className="linkBtn first-bag-gallery" onClick={() => gallery.current?.click()} disabled={busy}>Выбрать фото из галереи</button>
    </div>}
    {file && <div className="first-bag-fields">
      <p className="small">Фото выбрано. Для распознавания уменьшенная копия уйдёт AI‑сервису. BrewMate не добавляет снимок в журнал.</p>
      <button ref={recognizeButton} type="button" className="btn" aria-disabled={busy} onClick={() => void recognize()}>
        {busy ? 'Читаю этикетку…' : 'Распознать этикетку'}
      </button>
    </div>}
    {status && <p role="status" className="small">{status}</p>}
    {form && <form className="first-bag-fields" aria-labelledby={titleId} onSubmit={async e => {
      e.preventDefault()
      if (saving || !label.name.trim()) return
      setSaving(true)
      if (!await onConfirm({ ...label, name: label.name.trim(), origin: label.origin.trim(), notes: label.notes.trim() })) setSaving(false)
    }}>
      <label>Название зерна<input ref={nameInput} value={label.name} required maxLength={120} onChange={e => update({ name: e.target.value })} /></label>
      <label>Страна или регион<input value={label.origin} maxLength={160} onChange={e => update({ origin: e.target.value })} /></label>
      <details className="first-bag-fields">
        <summary>{secondaryFacts.length ? secondaryFacts.join(' · ') : 'Обработка, обжарка и заметки'}</summary>
        <label>Обработка<select value={label.process ?? ''} onChange={e => update({ process: e.target.value as PackageLabel['process'] || undefined })}>
          <option value="">Не указана</option><option value="washed">Мытая</option><option value="natural">Натуральная</option>
          <option value="honey">Хани</option><option value="anaerobic">Анаэробная</option><option value="other">Другая</option>
        </select></label>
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
