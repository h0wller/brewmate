import { useEffect, useId, useRef, useState } from 'react'
import { BEAN_PROCESSES, readProcessLabelText } from './beans/processLabel'
import { VarietalOptions } from './beans/VarietalOptions'
import { LabelCropEditor } from './beans/LabelCropEditor'
import { inspectExperimentalImage } from './ai/experimentalImageAdmission'
import { type LabelCrop, fullLabelCrop, validLabelCrop } from './ai/labelCrop'
import { BeanElevationField } from './beans/BeanElevationField'
import { formatBeanElevation, parseBeanElevation } from './beans/beanFacts'
import { type PackageLabel } from './ai/packageLabel'
import { manualCountryTextFromScan } from './ai/localLabelText'
import { evidenceNames, evidenceOrigins, evidenceText, recordLabelRead, type LabelScanEvidence } from './ai/labelScanEvidence'
import { compactLabelDraft, emptyLabelReview, editLabelReview, mergeLabelReview, replaceLabelPhoto, clearUnconfirmedProcess } from './ai/compactLabelDraft'
import { englishProcessLabels, firstBagMessages, previewLocale } from './i18n/firstBagMessages'
import { setFirstBagActivity } from './pwa/firstBagActivity'
import './firstBag.css'
import { Icon } from './ui/shell/Icon'
import type { ExperimentalChoice } from './ai/paddleLabelExperiment'
const PADDLE_EXPERIMENT = import.meta.env.VITE_BM_PADDLE_EXPERIMENT === '1'

export function FirstBagEntry({ onConfirm, onCancel, compactEntry = false }: {
  onConfirm: (label: PackageLabel) => Promise<boolean>
  onCancel?: () => void
  compactEntry?: boolean
}) {
  const locale = previewLocale(window.location.search)
  const en = locale === 'en'
  const m = firstBagMessages[locale]
  const experimentalCropLabel = en ? 'Experimental scan of selected area (38 MB first use)' : 'Новое распознавание выделенного (эксперимент, 38 МБ при первом запуске)'
  const id = useId()
  const capture = useRef<HTMLInputElement>(null)
  const gallery = useRef<HTMLInputElement>(null)
  const nameInput = useRef<HTMLInputElement>(null)
  const originInput = useRef<HTMLInputElement>(null)
  const heightInput = useRef<HTMLInputElement>(null)
  const details = useRef<HTMLDetailsElement>(null)
  const manualButton = useRef<HTMLButtonElement>(null)
  const cropButton = useRef<HTMLButtonElement>(null)
  const owner = useRef<object>({})
  const generation = useRef(0)
  const run = useRef<AbortController | null>(null)
  const touched = useRef(new Set<keyof PackageLabel>())
  const confirmedPhotoFields = useRef(new Set<keyof PackageLabel>())
  const [open, setOpen] = useState(false)
  const [review, setReview] = useState(emptyLabelReview)
  const label = review.label
  const [elevationText, setElevationText] = useState('')
  const [heightTouched, setHeightTouched] = useState(false)
  const processTextInput = useRef<HTMLTextAreaElement>(null)
  const [photo, setPhoto] = useState<{ file: File; url: string } | null>(null)
  const photoSize = useRef<{w:number;h:number} | null>(null)
  const [previewFailed, setPreviewFailed] = useState(false)
  const [editingPhoto, setEditingPhoto] = useState(false)
  const [crop, setCrop] = useState<LabelCrop | undefined>()
  const [busy, setBusy] = useState(false)
  const [saving, setSaving] = useState(false)
  const saveLock = useRef(false)
  const [scanEvidence,setScanEvidence] = useState<LabelScanEvidence>([])
  const [experimentalRaw,setExperimentalRaw] = useState<string|null>(null)
  const [experimentalFresh,setExperimentalFresh] = useState(false)
  const raw = experimentalRaw ?? evidenceText(scanEvidence, en)
  const suggestions = evidenceNames(scanEvidence)
  const [status, setStatus] = useState('')
  const [scanned, setScanned] = useState(false)
  const [experimental, setExperimental] = useState<ExperimentalChoice[]>([])
  const [scanHasName, setScanHasName] = useState(false)
  const [copyState, setCopyState] = useState<'idle' | 'done' | 'failed'>('idle')

  useEffect(() => () => { generation.current++; run.current?.abort(); setFirstBagActivity(owner.current, false) }, [])
  useEffect(() => () => { if (photo) URL.revokeObjectURL(photo.url) }, [photo])

  const start = () => {
    setFirstBagActivity(owner.current, true)
    setOpen(true)
  }
  const stopScan = () => {
    generation.current++
    run.current?.abort()
    run.current = null
    setBusy(false)
  }
  const reset = () => {
    stopScan()
    touched.current.clear()
    confirmedPhotoFields.current.clear()
    setReview(emptyLabelReview())
    setElevationText('')
    setHeightTouched(false)
    setPhoto(null)
    setPreviewFailed(false)
    photoSize.current = null
    setEditingPhoto(false)
    setCrop(undefined)
    setScanEvidence([]); setExperimental([]); setExperimentalRaw(null)
    setStatus('')
    setScanned(false)
    setScanHasName(false)
    setCopyState('idle')
    setOpen(false)
    setFirstBagActivity(owner.current, false)
  }
  const cancel = () => {
    if (saveLock.current) return
    reset()
    onCancel?.()
    if (!onCancel) requestAnimationFrame(() => manualButton.current?.focus())
  }
  const clearPhotoReview = () => {
    confirmedPhotoFields.current.clear()
    const edited = new Set(touched.current)
    setReview(previous => replaceLabelPhoto(previous, edited))
    if (!edited.has('elevationM')) setElevationText('')
  }
  const manual = () => {
    start()
    requestAnimationFrame(() => nameInput.current?.focus())
  }
  const select = async (file?: File) => {
    if (!file || saveLock.current) return
    stopScan()
    start()
    clearPhotoReview()
    const request = generation.current
    if (PADDLE_EXPERIMENT) setPhoto(null)
    setPreviewFailed(false)
    photoSize.current = null
    setEditingPhoto(false)
    setCrop(undefined)
    setScanEvidence([]); setExperimental([]); setExperimentalRaw(null)
    setScanned(false)
    setScanHasName(false)
    setStatus('')
    setCopyState('idle')
    if (PADDLE_EXPERIMENT) {
      // Preview itself decodes the original; admit input before creating its URL.
      const admission = await inspectExperimentalImage(file)
      if (request !== generation.current || saveLock.current) return
      if (!admission.ok) {
        setStatus(admission.reason==='bytes'||admission.reason==='dimensions'
          ? (en?'Photo exceeds the experimental scan budget (16 MP, 16 MiB, 6000 px). Choose a smaller JPEG/PNG or enter manually.':'Фото слишком большое для нового OCR (16 Мп, 16 МиБ, 6000 px). Выбери меньший JPEG/PNG или введи вручную.')
          : (en?'Experimental scan accepts static JPEG or PNG. Choose another photo or enter manually.':'Новый OCR принимает обычный JPEG или PNG. Выбери другое фото или введи вручную.'))
        return
      }
    }
    setPhoto({ file, url: URL.createObjectURL(file) })
  }
  const update = (patch: Partial<PackageLabel>) => {
    for (const key of Object.keys(patch) as (keyof PackageLabel)[]) touched.current.add(key)
    const edited = new Set(touched.current), confirmed = new Set(confirmedPhotoFields.current)
    setReview(prev => editLabelReview(readProcessLabelText(patch.processLabelText) ? clearUnconfirmedProcess(prev, edited, confirmed) : prev, patch))
  }
  const scan = async (enhanced = false, region: LabelCrop | null | undefined = crop, titleOnly = false) => {
    if (!photo || run.current || saveLock.current) return
    const request = ++generation.current
    const controller = new AbortController()
    run.current = controller
    setBusy(true)
    setExperimental([]); setExperimentalRaw(null)
    setStatus('')
    try {
      const jpeg = await import('./ai/localLabelImage')
        .then(module => enhanced ? module.prepareEnhancedLocalLabelImage(photo.file, region ?? undefined) : module.prepareLocalLabelImage(photo.file, region ?? undefined))
        .catch(() => null)
      if (request !== generation.current) return
      if (!jpeg) {
        setStatus(en ? 'Could not open the photo. Enter the details below.' : 'Фото не открылось. Заполни поля ниже.')
        return
      }
      const { readLabelOnDevice } = await import('./ai/localLabelOcr')
      const size = photoSize.current
      const line = titleOnly || region && size && (region.w * size.w) / (region.h * size.h) >= 6
      let rows: string[] | undefined
      const text = await readLabelOnDevice(jpeg, controller.signal, line ? 'line' : 'sparse',
        enhanced ? undefined : async () => (await import('./ai/localLabelImage')).prepareEnhancedLocalLabelImage(photo.file,region ?? undefined),
        !en && !!line, lines => { rows = lines })
      if (request !== generation.current) return
      setCopyState('idle')
      const candidates = rows ?? text.split(/\r?\n/)
      const choices = [...new Set(candidates.map(row => compactLabelDraft(row,'title').name).filter(Boolean))]
      setScanEvidence(previous => recordLabelRead(previous,text,choices.slice(0,8),enhanced))
      const draft = compactLabelDraft(text, titleOnly ? 'title' : 'facts', rows)
      const found = Object.values(draft).some(Boolean)
      setScanned(true)
      setScanHasName(Boolean(draft.name))
      if (found) {
        // Draft suggestions are only merged into untouched, empty fields.
        const edited = new Set(touched.current)
        const nameConfirmedFromPhoto = confirmedPhotoFields.current.has('name')
        setReview(prev => {
          if (titleOnly && draft.name && prev.fromOcr.has('name') && !edited.has('name') && !nameConfirmedFromPhoto) {
            return { ...prev, label: { ...prev.label, name: draft.name } }
          }
          // A prior confirmed literal is not a classified process. Legacy OCR
          // may still suggest other fields but must not silently narrow this one.
          return mergeLabelReview(prev, readProcessLabelText(prev.label.processLabelText) ? {...draft, process:undefined} : draft, edited)
        })
        if (draft.elevationM && !edited.has('elevationM')) setElevationText(prev => prev.trim() ? prev : formatBeanElevation(draft.elevationM))
        setStatus(titleOnly && edited.has('name')
          ? (en ? 'Kept your edited name.' : 'Оставил введённое тобой название.')
          : (en ? 'Check the filled fields, then save.' : 'Проверь заполненные поля и сохрани.'))
      } else {
        setStatus(en ? 'Couldn’t find reliable details. Select one line or enter the name below.' : 'Не нашёл надёжных данных. Выдели одну строку с названием или введи его вручную.')
      }
    } catch {
      if (request === generation.current) setStatus(en ? 'Could not read the photo. Enter the details below.' : 'Не удалось прочитать фото. Заполни поля ниже.')
    } finally {
      if (request === generation.current) {
        run.current = null
        setBusy(false)
      }
    }
  }
  const scanPaddle = async (region: LabelCrop | null | undefined = crop) => {
    if (!PADDLE_EXPERIMENT || !photo || run.current || saveLock.current || region && !validLabelCrop(region)) return
    const request = ++generation.current
    const controller = new AbortController()
    run.current = controller
    setBusy(true); setExperimental([]); setExperimentalFresh(false); setExperimentalRaw(previous => region ? '' : previous ?? ''); setCopyState('idle'); setStatus('')
    try {
      // Only a selected crop is prepared. The full photo reaches the runtime byte-for-byte.
      let input = photo.file
      if (region) {
        const { prepareLocalLabelImage } = await import('./ai/localLabelImage')
        if (request !== generation.current) return
        const jpeg = await prepareLocalLabelImage(photo.file, region)
        if (request !== generation.current) return
        const bytes = Uint8Array.from(atob(jpeg.slice(jpeg.indexOf(',') + 1)), char => char.charCodeAt(0))
        input = new File([bytes], 'label-crop.jpg', { type: 'image/jpeg' })
      }
      const module = await import('./ai/paddleLabelExperiment')
      if (request !== generation.current) return
      const result = await module.scanExperimentalLabel(input, controller.signal)
      if (request !== generation.current) return
      setCopyState('idle'); setExperimentalRaw(result.text); setExperimentalFresh(true)
      setExperimental(result.choices)
      setStatus(en ? 'Review the suggestions. Nothing was filled automatically.' : 'Проверь предложения. Поля не заполнены автоматически.')
    } catch {
      if (request === generation.current) setStatus(en ? 'Experimental scan unavailable. Use the regular scan or enter manually.' : 'Экспериментальное чтение недоступно. Используй обычное чтение или ручной ввод.')
    } finally {
      if (request === generation.current) { run.current=null; setBusy(false) }
    }
  }
  const selectCrop = (region: LabelCrop) => {
    const full = region.x === fullLabelCrop.x && region.y === fullLabelCrop.y && region.w === fullLabelCrop.w && region.h === fullLabelCrop.h
    // A selected crop changes the evidence scope even if decoding fails
    // or the user stops the scan. Already confirmed fields are kept.
    setScanEvidence([]); setExperimental([]); setExperimentalRaw(null)
    setCopyState('idle'); setScanned(false); setScanHasName(false)
    setCrop(full ? undefined : region)
    setEditingPhoto(false)
    return full ? null : region
  }
  const applyExperimental = (choice: ExperimentalChoice) => {
    if (!choice.patch || busy || saving || touched.current.has(choice.field) || label[choice.field] || choice.field==='elevationM' && elevationText.trim()) return
    confirmedPhotoFields.current.add(choice.field)
    const edited = new Set(touched.current), confirmed = new Set(confirmedPhotoFields.current)
    setReview(previous => {
      const base = readProcessLabelText(choice.patch?.processLabelText) ? clearUnconfirmedProcess(previous, edited, confirmed) : previous
      return mergeLabelReview(base, {...base.label,...choice.patch}, edited)
    })
    if (choice.patch.elevationM) setElevationText(formatBeanElevation(choice.patch.elevationM))
    setExperimental(previous => previous.filter(item => item.field !== choice.field))
  }
  const originCandidates = !busy && raw && experimentalRaw===null ? evidenceOrigins(scanEvidence) : []
  const originChoices = !label.origin.trim() && !touched.current.has('origin') ? originCandidates : []
  const manualCountryText = PADDLE_EXPERIMENT && !busy && experimentalFresh && experimentalRaw && !label.origin.trim() && !touched.current.has('origin') && !experimental.some(item=>item.field==='origin')
    ? manualCountryTextFromScan(experimentalRaw) : undefined
  const nameChoices = !busy && !label.name.trim() && raw && experimentalRaw===null
    ? suggestions.filter(row => !originCandidates.some(choice => choice.value.toLowerCase() === row.trim().replace(/\.$/u,'').toLowerCase()))
    : []
  const elevationM = parseBeanElevation(elevationText)
  const badElevation = Boolean(elevationText.trim() && !elevationM)
  const processLabelText = readProcessLabelText(label.processLabelText)
  const badProcessText = label.processLabelText !== undefined && !processLabelText
  const processTextLabel = en ? 'Processing — printed on bag' : 'Обработка — надпись на пачке'
  const brief = [
    label.process && (en ? englishProcessLabels[label.process] : BEAN_PROCESSES.find(([key]) => key === label.process)?.[1]),
    label.variety,
    processLabelText && (en ? 'Printed: ' : 'Надпись: ') + processLabelText,
    elevationM && formatBeanElevation(elevationM) + (en ? ' m' : ' м'),
    label.roastLevel && m[label.roastLevel],
    label.roastDate,
    label.notes,
  ].filter(Boolean)


  return <section className="card first-bag compact-bag" data-compact-entry={compactEntry && !open ? '' : undefined} lang={locale} aria-labelledby={id}>
    <h2 id={id}>{m.title}</h2>
    <input type="file" accept="image/*" capture="environment" hidden ref={capture}
      onChange={e => { void select(e.currentTarget.files?.[0]); e.currentTarget.value = '' }} />
    <input type="file" accept="image/*" hidden ref={gallery}
      onChange={e => { void select(e.currentTarget.files?.[0]); e.currentTarget.value = '' }} />
    {!open ? compactEntry ? <div className="today-bag-actions">
      <button type="button" className="today-bag-photo" onClick={() => gallery.current?.click()} aria-label={en ? 'Add bag photo' : 'Добавить фото пачки'}><Icon name="plus" size={21} /></button>
      <button ref={manualButton} type="button" className="today-bag-manual" onClick={manual}>{m.manual}</button>
    </div> : <>
      <button ref={manualButton} autoFocus={Boolean(onCancel)} type="button" className="btn" onClick={manual}>{m.manual}</button>
      <div className="compact-bag-photo-actions">
        <button type="button" className="btn secondary" onClick={() => capture.current?.click()}>{m.takePhoto}</button>
        <button type="button" className="btn secondary" onClick={() => gallery.current?.click()}>{m.gallery}</button>
      </div>
      {onCancel && <button type="button" className="linkBtn" onClick={cancel}>{m.cancel}</button>}
    </> : <form className={editingPhoto ? "first-bag-fields compact-bag-form editing" : "first-bag-fields compact-bag-form"} aria-labelledby={id} onSubmit={async e => {
      e.preventDefault()
      if (saveLock.current || editingPhoto) return
      if (!label.name.trim()) {
        nameInput.current?.setCustomValidity(m.requiredName)
        nameInput.current?.reportValidity()
        return
      }
      setHeightTouched(true)
      if (badElevation) {
        if (details.current) details.current.open = true
        heightInput.current?.focus()
        return
      }
      if (badProcessText) {
        if (details.current) details.current.open = true
        processTextInput.current?.focus()
        return
      }
      stopScan()
      saveLock.current = true
      setSaving(true)
      try {
        if (await onConfirm({ ...label, elevationM, name: label.name.trim(), origin: label.origin.trim(), notes: label.notes.trim() })) {
          reset()
        } else setStatus(en ? 'Could not save. Your draft is still here.' : 'Не удалось сохранить. Черновик остался.')
      } catch {
        setStatus(en ? 'Could not save. Your draft is still here.' : 'Не удалось сохранить. Черновик остался.')
      } finally {
        saveLock.current = false
        setSaving(false)
      }
    }}>
      {photo && editingPhoto && !previewFailed && <LabelCropEditor src={photo.url} crop={crop} en={en}
        onCancel={() => { setEditingPhoto(false); requestAnimationFrame(() => cropButton.current?.focus()) }}
        onRead={(region, titleOnly) => { void scan(false, selectCrop(region), titleOnly) }}
        experimental={PADDLE_EXPERIMENT ? { label: experimentalCropLabel, onRead: region => { void scanPaddle(selectCrop(region)) } } : undefined} />}
      {photo && !editingPhoto && <div className="compact-bag-photo">
        {previewFailed && !status && <p className="small">{en ? 'Could not preview the photo.' : 'Не удалось показать фото.'}</p>}
        {!previewFailed && <button type="button" ref={cropButton} className="compact-bag-photo-view" disabled={busy || saving}
          aria-label={en ? 'Crop photo' : 'Обрезать фото'} onClick={() => setEditingPhoto(true)}>
          <img src={photo.url} alt={m.photoAlt} onLoad={e=>{photoSize.current={w:e.currentTarget.naturalWidth,h:e.currentTarget.naturalHeight}}} onError={() => setPreviewFailed(true)} />
          <span>{en ? 'Crop photo' : 'Обрезать фото'}</span>
        </button>}
        <div className="compact-bag-photo-controls">
          {scanned && scanHasName && !busy ? <p className="compact-bag-read-label">{en ? 'Read on this device' : 'Прочитано на устройстве'}</p>
            : <button type="button" className="btn secondary" disabled={busy || saving} onClick={() => void scan()}>
              {busy ? m.localBusy : scanned || status ? m.localRetry : m.localScan}
            </button>}
        </div>
        {PADDLE_EXPERIMENT && !busy && <button type="button" className="btn secondary" disabled={saving} onClick={() => void scanPaddle()}>{crop ? experimentalCropLabel : en ? 'Experimental local scan (38 MB first use)' : 'Новое распознавание (эксперимент, 38 МБ при первом запуске)'}</button>}
        {busy ? <button type="button" className="linkBtn compact-bag-photo-secondary" onClick={() => { stopScan(); setStatus('') }}>{en ? 'Stop scanning' : 'Остановить чтение'}</button>
            : <div className="compact-bag-inline compact-bag-photo-secondary">
              <button type="button" className="linkBtn" disabled={saving} onClick={() => capture.current?.click()}>{m.retake}</button>
              <button type="button" className="linkBtn" disabled={saving} onClick={() => gallery.current?.click()}>{m.gallery}</button>
              <button type="button" className="linkBtn" disabled={saving} onClick={() => { stopScan(); if (PADDLE_EXPERIMENT) clearPhotoReview(); setPhoto(null); setCrop(undefined); setScanEvidence([]); setExperimental([]); setExperimentalRaw(null); setScanned(false); setScanHasName(false); setStatus('') }}>{en ? 'Remove' : 'Убрать'}</button>
            </div>}
      </div>}
      {photo && !editingPhoto && !busy && scanned && !scanHasName && <button type="button" className="linkBtn compact-bag-enhance" disabled={saving} onClick={() => void scan(true)}>{m.localEnhance}</button>}
      {PADDLE_EXPERIMENT && !busy && experimental.length>0 && <section aria-label={en ? 'Experimental OCR suggestions' : 'Предложения нового OCR'} className="compact-bag-details">
        <p className="small">{en ? 'Select only values you can verify on the label.' : 'Выбирай только то, что видно на этикетке.'}</p>
        {experimental.map((choice,index)=><div key={index}><small>{choice.originKind==='region' ? (en?'Region on the bag':'Регион с пачки') : ({name:m.name,origin:m.origin,variety:m.variety,process:m.process,processLabelText:processTextLabel,roastDate:m.roastDate,elevationM:en?'Elevation':'Высота'})[choice.field]}</small>
          {choice.patch && !label[choice.field] && !touched.current.has(choice.field) && !(choice.field==='elevationM'&&elevationText.trim()) ? <button type="button" className="chip" disabled={saving} onClick={()=>applyExperimental(choice)}>{choice.literal}</button> : <p>{choice.literal} · {en?'Review manually':'Проверь вручную'}</p>}
          <small>{choice.evidence}</small></div>)}
      </section>}
      {status && <p role="status" className="compact-bag-status small">{status}</p>}
      <fieldset className="compact-bag-inputs" disabled={saving}><label>{m.name}<input ref={nameInput} value={label.name} required maxLength={120} autoComplete="off" placeholder={en ? 'e.g. Colombia Geisha' : 'Например, Колумбия Гейша'}
        onChange={e => { e.currentTarget.setCustomValidity(''); update({ name: e.target.value }) }} /></label>
      {nameChoices.length > 0 && <details className="compact-bag-details">
        <summary>{en ? 'Choose a name from the photo' : 'Выбрать название с фото'}</summary>
        {nameChoices.map(row => <button key={row} type="button" className="chip name-choice"
          onClick={()=>{update({name:row});setStatus('');nameInput.current?.focus()}}>{row}</button>)}
      </details>}
      <label>{m.origin}<input ref={originInput} value={label.origin} maxLength={160} placeholder={en ? 'Optional' : 'Необязательно'}
        onChange={e => update({ origin: e.target.value })} /></label>
      {originChoices.length > 0 && <div className="compact-bag-origin-choices" role="group" aria-label={en ? 'Origin suggestions from the photo' : 'Подсказки происхождения с фото'}>
        <p className="small">{en ? 'Select only if it matches the label:' : 'Выбери, если совпадает с этикеткой:'}</p>
        {originChoices.map(choice => <button key={choice.value.toLowerCase()} type="button" className="chip origin-choice" onClick={() => {
          update({origin:choice.value}); setStatus(''); originInput.current?.focus()
        }}><span>{choice.value}</span>{choice.source !== choice.value && <small>{choice.source}</small>}</button>)}
      </div>}
      {manualCountryText && <details className="compact-bag-details">
        <summary>{en?'Choose country text manually':'Выбрать страну из текста вручную'}</summary>
        <p className="small">{en?'Check that this is where the coffee was grown, not the roaster, brand, or variety.':'Проверь, что это происхождение, а не обжарщик, бренд или разновидность.'}</p>
        <button type="button" className="chip" onClick={()=>{update({origin:manualCountryText});setStatus('');originInput.current?.focus()}}>{manualCountryText}</button>
      </details>}
      <details ref={details} className="compact-bag-details">
        <summary><span>{en ? 'More about the coffee (optional)' : 'Ещё о зерне (необязательно)'}</span>
          {brief.length > 0 && <small className="compact-bag-brief">{brief.join(' · ')}</small>}
        </summary>
        <div className="first-bag-fields">
          <label>{m.process}<select aria-label={m.process} value={label.process ?? ''} onChange={e => update({ process: e.target.value as PackageLabel['process'] || undefined })}>
            <option value="">{m.unspecified}</option>
            {BEAN_PROCESSES.map(([key, text]) => <option key={key} value={key}>{en ? englishProcessLabels[key] : text}</option>)}
          </select></label>
          {PADDLE_EXPERIMENT && <label>{processTextLabel}<textarea ref={processTextInput} rows={1} value={label.processLabelText ?? ''} aria-invalid={badProcessText || undefined} aria-describedby={badProcessText ? id+'-process-text-error' : undefined} onChange={e => update({ processLabelText:e.target.value || undefined })} /></label>}
          {PADDLE_EXPERIMENT && badProcessText && <p id={id+'-process-text-error'} role="alert" className="small">{en?'Enter a single line of at most 140 characters.':'Введи одну строку без управляющих символов (до 140 символов).'}</p>}
          <label>{m.variety}<input value={label.variety ?? ''} maxLength={140} list={id + '-varieties'} onChange={e => update({ variety: e.target.value })} /></label>
          <VarietalOptions id={id + '-varieties'} />
          <BeanElevationField locale={locale} inputRef={heightInput} value={elevationText}
            onChange={value => { touched.current.add('elevationM'); setElevationText(value) }}
            onBlur={() => setHeightTouched(true)} invalid={heightTouched && badElevation} />
          <label>{m.roast}<select aria-label={m.roast} value={label.roastLevel ?? ''} onChange={e => update({ roastLevel: e.target.value as PackageLabel['roastLevel'] || undefined })}>
            <option value="">{m.unspecified}</option><option value="light">{m.light}</option><option value="medium">{m.medium}</option><option value="dark">{m.dark}</option>
          </select></label>
          <label>{m.roastDate}<input type="date" value={label.roastDate ?? ''} onChange={e => update({ roastDate: e.target.value || undefined })} /></label>
          <label>{m.notes}<textarea value={label.notes} maxLength={400} rows={2} onChange={e => update({ notes: e.target.value })} /></label>
        </div>
      </details></fieldset>
      <button type="submit" className="btn compact-bag-save" disabled={saving}>{m.confirm}</button>
      <div className="compact-bag-inline">
        {!photo && <>
          <button type="button" className="linkBtn" disabled={saving} onClick={() => capture.current?.click()}>{m.takePhoto}</button>
          <button type="button" className="linkBtn" disabled={saving} onClick={() => gallery.current?.click()}>{m.gallery}</button>
        </>}
        <button type="button" className="linkBtn" disabled={saving} onClick={cancel}>{m.cancel}</button>
      </div>
      {raw && <details className="first-bag-label-text compact-bag-raw">
        <summary>{en ? 'Original scan text' : 'Исходный текст распознавания'}</summary>
        <div className="first-bag-label-raw" role="region" aria-label={m.labelText} tabIndex={0}>{raw}</div>
        <button type="button" className="linkBtn" onClick={async () => {
          try { await navigator.clipboard.writeText(raw); setCopyState('done') } catch { setCopyState('failed') }
        }}>{m.copyText}</button>
        <p className="small" aria-live="polite">{copyState==='done' ? m.copied : copyState==='failed' ? m.copyUnavailable : ''}</p>
      </details>}
    </form>}
  </section>
}
