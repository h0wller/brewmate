import { type ReactNode, Fragment, useEffect, useId, useRef, useState } from 'react'
import { AIError, loadAIConfig, recognizePackageLabel } from './ai/client'
import { prepareLabelImage } from './ai/image'
import { BEAN_PROCESSES } from './beans/processLabel'
import { VarietalOptions } from './beans/VarietalOptions'
import { BeanElevationField } from './beans/BeanElevationField'
import { BeanGlossary } from './beans/BeanGlossary'
import { formatBeanElevation, parseBeanElevation } from './beans/beanFacts'
import { EMPTY_PACKAGE_LABEL, hasPackageLabel, type PackageLabel } from './ai/packageLabel'
import { localLabelFieldsWithSources, type LabelFieldSources } from './ai/localLabelText'
import { englishProcessLabels, firstBagMessages, previewLocale } from './i18n/firstBagMessages'
import { setFirstBagActivity } from './pwa/firstBagActivity'
import './firstBag.css'

const labelTargetKeys = ['name', 'origin', 'variety', 'notes'] as const
type LabelTarget = typeof labelTargetKeys[number]

export function FirstBagEntry({ onConfirm, onCancel }: {
  onConfirm: (label: PackageLabel) => Promise<boolean>
  onCancel?: () => void
}) {
  const locale = previewLocale(window.location.search)
  const m = firstBagMessages[locale]
  const labelTargets = {
    name: { title: m.name, maxLength: 120 },
    origin: { title: m.origin, maxLength: 160 },
    variety: { title: m.variety, maxLength: 140 },
    notes: { title: m.notes, maxLength: 400 },
  }
  const scanErrors = {
    limit_user: m.userLimit, limit_global: m.globalLimit, busy: m.busy,
    unavailable: m.unavailable, network: m.network, timeout: m.timeout, bad: m.scanFailed,
  }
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
  const activityOwner = useRef<object>({})
  const localRun = useRef<AbortController | null>(null)
  const returnFocus = useRef(false)
  const revealEnhancedText = useRef(false)
  const [photo, setPhoto] = useState<{ file: File; url: string } | null>(null)
  const [previewFailed, setPreviewFailed] = useState(false)
  const [localOnly, setLocalOnly] = useState(false)
  const file = photo?.file
  const [elevationText, setElevationText] = useState('')
  const [heightTouched, setHeightTouched] = useState(false)
  // Keep the initial scan separate so typing or clearing a value never moves a focused field.
  const [form, setForm] = useState<false | 'manual' | PackageLabel>(false)
  const scan = form && form !== 'manual' ? form : null
  const extra = useRef<HTMLDetailsElement>(null)
  const manualFacts = useRef<HTMLDetailsElement>(null)
  const [label, setLabel] = useState<PackageLabel>(EMPTY_PACKAGE_LABEL)
  const [sources, setSources] = useState<LabelFieldSources>({})
  const [busy, setBusy] = useState<'cloud' | 'local' | false>(false)
  const [localText, setLocalText] = useState('')
  const [target, setTarget] = useState<LabelTarget>('name')
  const [lastInsertion, setLastInsertion] = useState<{ target: LabelTarget; previous: string } | null>(null)
  const [labelFeedback, setLabelFeedback] = useState('')
  const [showRawText, setShowRawText] = useState(false)
  const [showAllLabelLines, setShowAllLabelLines] = useState(false)
  const [saving, setSaving] = useState(false)
  const [status, setStatus] = useState('')
  useEffect(() => () => { generation.current++; localRun.current?.abort(); setFirstBagActivity(activityOwner.current, false) }, [])
  useEffect(() => () => { if (photo) URL.revokeObjectURL(photo.url) }, [photo])
  useEffect(() => {
    if (form) {
      if (revealEnhancedText.current) {
        revealEnhancedText.current = false
        const details = labelSummary.current?.parentElement
        if (details instanceof HTMLDetailsElement) details.open = true
      }
      if (!scan || (localOnly && !scan.name.trim())) nameInput.current?.focus()
      else {
        (labelSummary.current ?? nameInput.current)?.focus()
        nameInput.current?.closest('section')?.scrollIntoView({ block: 'start' })
      }
    } else if (file) photoCaption.current?.focus()
    else if (returnFocus.current) {
      returnFocus.current = false
      cameraButton.current?.focus()
    }
  }, [form, file, scan, localOnly])

  const reset = (focus = true, keepPhotoForReference = false) => {
    generation.current++
    localRun.current?.abort()
    revealEnhancedText.current = false
    if (!keepPhotoForReference) {
      setLocalText('')
      setPhoto(null)
      setPreviewFailed(false)
      setLocalOnly(false)
    }
    setTarget('name')
    setLastInsertion(null)
    setLabelFeedback('')
    setShowRawText(false)
    setShowAllLabelLines(false)
    setForm(false)
    setLabel(EMPTY_PACKAGE_LABEL)
    setSources({})
    setElevationText('')
    setHeightTouched(false)
    setBusy(false)
    setStatus('')
    returnFocus.current = focus
  }
  const cancel = () => {
    if (saving) return
    reset(!onCancel)
    setFirstBagActivity(activityOwner.current, false)
    onCancel?.()
  }
  const manual = () => {
    setFirstBagActivity(activityOwner.current, true)
    // An interrupted or failed scan keeps the original as a local reference.
    reset(false, Boolean(photo && (status || busy) && !previewFailed))
    setLocalText(localText)
    setForm('manual')
  }
  const select = (next?: File) => {
    if (!next) return
    setFirstBagActivity(activityOwner.current, true)
    reset(false)
    setPhoto({ file: next, url: URL.createObjectURL(next) })
  }
  const recognize = async () => {
    if (!file || busy || localOnly) return
    const request = ++generation.current
    setBusy('cloud')
    setStatus('')
    try {
      const image = await prepareLabelImage(file).catch(() => null)
      if (request !== generation.current) return
      if (!image) {
        setStatus(m.photoFailed)
        return
      }
      const result = await recognizePackageLabel(loadAIConfig(), image)
      if (request !== generation.current) return
      if (!hasPackageLabel(result)) {
        setStatus(m.emptyScan)
        return
      }
      setLocalText('')
      setLabel(result)
      setSources({})
      setElevationText(formatBeanElevation(result.elevationM))
      setStatus(m.checkScan)
      setPhoto(null)
      setForm(result)
    } catch (error) {
      if (request !== generation.current) return
      setStatus(error instanceof AIError ? scanErrors[error.kind] : scanErrors.busy)
    } finally {
      if (request === generation.current) setBusy(false)
    }
  }
  const recognizeLocally = async (enhanced = false) => {
    if (!file || busy) return
    const request = ++generation.current
    const controller = new AbortController()
    localRun.current = controller
    setLocalOnly(true)
    setBusy('local')
    setStatus('')
    try {
      const jpeg = await (enhanced
        ? import('./ai/localLabelImage').then(({ prepareEnhancedLocalLabelImage }) => prepareEnhancedLocalLabelImage(file))
        : prepareLabelImage(file)).catch(() => null)
      if (request !== generation.current) return
      if (!jpeg) {
        setStatus(m.photoFailed)
        return
      }
      const { readLabelOnDevice } = await import('./ai/localLabelOcr')
      const text = await readLabelOnDevice(jpeg, controller.signal)
      if (request !== generation.current) return
      if ((text.match(/\p{L}/gu)?.length ?? 0) < 8) {
        setStatus(m.localFailed)
        return
      }
      setLocalText(text)
      if (enhanced) {
        // A high-contrast pass can recover OCR text but also artifacts. The
        // user selects the literal lines; no new inferred facts are applied.
        revealEnhancedText.current = true
        setLabel(EMPTY_PACKAGE_LABEL)
        setSources({})
        setElevationText('')
        setStatus(m.localEnhancedDone)
        setForm('manual')
        return
      }
      const { label: fields, sources: fieldSources } = localLabelFieldsWithSources(text)
      if (!hasPackageLabel(fields)) {
        const missing = [fields.name ? '' : m.name, fields.origin ? '' : m.origin].filter(Boolean).join(', ')
        setStatus(m.noFields(missing))
        return
      }
      setLabel(fields)
      setSources(fieldSources)
      setElevationText(formatBeanElevation(fields.elevationM))
      setStatus(m.localDone)
      // A partial scan needs the original as a local visual reference.
      if (fields.name.trim()) setPhoto(null)
      setForm(fields)
    } catch {
      if (request !== generation.current) return
      setStatus(m.localUnavailable)
    } finally {
      if (request === generation.current) {
        localRun.current = null
        setBusy(false)
      }
    }
  }
  const update = (patch: Partial<PackageLabel>) => {
    setLabel(old => ({ ...old, ...patch }))
    // A manual edit invalidates the OCR source for that field.
    const editedFields = Object.keys(patch) as (keyof PackageLabel)[]
    setSources(old => {
      if (!editedFields.some(f => f in old)) return old
      const next = { ...old }
      for (const f of editedFields) delete next[f as keyof LabelFieldSources]
      return next
    })
  }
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
    const append = target === 'name' || target === 'notes'
    if (trimmed === line || (append && trimmed.endsWith(' ' + line))) {
      setLabelFeedback(m.alreadyInserted(title))
      return
    }
    const next = append && trimmed ? `${trimmed} ${line}` : line
    if (next.length > maxLength) {
      setLabelFeedback(m.lineTooLong(title))
      return
    }
    if (target === 'name') nameInput.current?.setCustomValidity('')
    if (target !== 'name') {
      const fieldGroup = target === 'notes' ? (!scan || !scan.notes ? extra.current : null)
        : !scan ? manualFacts.current : !scan[target] ? extra.current : null
      if (fieldGroup) fieldGroup.open = true
    }
    update({ [target]: next })
    setLastInsertion({ target, previous })
    setLabelFeedback(m.inserted(line, title, !append && Boolean(previous)))
  }
  const undoLabelInsertion = () => {
    if (!lastInsertion) return
    update({ [lastInsertion.target]: lastInsertion.previous })
    setLabelFeedback(m.insertionUndone(labelTargets[lastInsertion.target].title))
    setLastInsertion(null)
    targetSelect.current?.focus()
  }
  const copyLabelText = async () => {
    try {
      await navigator.clipboard.writeText(localText)
      setLabelFeedback(m.copied)
    } catch {
      setShowRawText(true)
      setLabelFeedback(m.copyUnavailable)
    }
  }
  const labelLines = [...new Set(localText.split(/\r?\n/).map(line => line.trim()).filter(Boolean))]
  // Filter only low-information fragments in the default view; all original
  // rows and the exact clipboard text remain available. No words are invented.
  const usefulLabelLines = labelLines.filter(line => {
    const letters = line.match(/\p{L}/gu)?.length ?? 0
    return letters >= 4 || (letters >= 2 && /\p{N}/u.test(line))
  })
  const displayedLabelLines = showAllLabelLines || !usefulLabelLines.length ? labelLines : usefulLabelLines
  const labelText = localText && <details className="first-bag-label-text">
    <summary ref={form ? labelSummary : undefined}>{m.labelText}</summary>
    {form && <div className="first-bag-fields">
      <label htmlFor={titleId + '-label-target'}>{m.target}</label>
      <select id={titleId + '-label-target'} ref={targetSelect} value={target} onChange={e => setTarget(e.target.value as LabelTarget)}>
        {labelTargetKeys.map(key => <option key={key} value={key}>{labelTargets[key].title}</option>)}
      </select>
      <p className="small">{target === 'name' || target === 'notes' ? m.buildName : m.replaceField}</p>
      <div className="first-bag-actions">
        <button type="button" className="btn secondary" onClick={() => void copyLabelText()}>{m.copyText}</button>
        {lastInsertion && <button type="button" className="btn secondary" onClick={undoLabelInsertion}>{m.undo}</button>}
        {usefulLabelLines.length > 0 && usefulLabelLines.length < labelLines.length &&
          <button type="button" className="btn secondary" aria-pressed={showAllLabelLines}
            onClick={() => setShowAllLabelLines(v => !v)}>{m.allLines}</button>}
      </div>
      <p className="small" role="status">{labelFeedback}</p>
      <ul className="first-bag-label-lines" role="list" aria-label={m.labelText} tabIndex={0}>
        {displayedLabelLines.map(line => <li key={line}>
          <button type="button" className="btn secondary"
            aria-label={m.insertLine(line, labelTargets[target].title, target === 'name' || target === 'notes')}
            onClick={() => insertLabelLine(line)}>{line}</button>
        </li>)}
      </ul>
    </div>}
    {(!form || showRawText) && <div className="first-bag-label-raw" role="region" aria-label={m.labelText} tabIndex={0}>{localText.split(/\r?\n/).filter(line => line.trim()).join("\n")}</div>}
  </details>
  const elevationM = parseBeanElevation(elevationText)
  const badElevation = Boolean(elevationText.trim() && !elevationM)

  const changeElevation = (value: string) => {
    setElevationText(value)
    setSources(old => {
      if (!old.elevationM) return old
      const next = { ...old }
      delete next.elevationM
      return next
    })
  }

  const sourceId = (field: keyof LabelFieldSources) => sources[field] ? `${titleId}-ocr-${field}` : undefined
  const sourceHint = (field: keyof LabelFieldSources) =>
    sources[field] ? <p id={sourceId(field)} className="small first-bag-field-source">{locale === 'en' ? 'Read from label' : 'Из текста этикетки'}: «{sources[field]}»</p> : null

  const fields = {
    origin: <>
      <label>{m.origin}<input value={label.origin} maxLength={labelTargets.origin.maxLength} aria-describedby={sourceId('origin')} onChange={e => editLabelField('origin', e.target.value)} /></label>
      {sourceHint('origin')}
    </>,
    process: <>
      <label>{m.process}<select value={label.process ?? ''} aria-describedby={sourceId('process')} onChange={e => update({ process: e.target.value as PackageLabel['process'] || undefined })}>
        <option value="">{m.unspecified}</option>
        {BEAN_PROCESSES.map(([key, text]) => <option key={key} value={key}>{locale === 'en' ? englishProcessLabels[key] : text}</option>)}
      </select></label>
      {sourceHint('process')}
    </>,
    variety: <>
      <label>{m.variety}
        <input value={label.variety ?? ''} maxLength={labelTargets.variety.maxLength} placeholder={m.varietyPlaceholder}
          list={titleId + '-variety-options'} aria-describedby={sourceId('variety')} onChange={e => editLabelField('variety', e.target.value)} />
      </label>
      {sourceHint('variety')}
      <VarietalOptions id={titleId + '-variety-options'} />
    </>,
    elevationM: <>
      <BeanElevationField locale={locale} inputRef={heightInput} value={elevationText} describedBy={sourceId('elevationM')} onChange={changeElevation} onBlur={() => setHeightTouched(true)} invalid={heightTouched && badElevation} />
      {sourceHint('elevationM')}
    </>,
    roastLevel: <label>{m.roast}<select value={label.roastLevel ?? ''} onChange={e => update({ roastLevel: e.target.value as PackageLabel['roastLevel'] || undefined })}>
      <option value="">{m.unspecified}</option><option value="light">{m.light}</option><option value="medium">{m.medium}</option><option value="dark">{m.dark}</option>
    </select></label>,
    roastDate: <>
      <label>{m.roastDate}<input type="date" value={label.roastDate ?? ''} aria-describedby={sourceId('roastDate')} onChange={e => update({ roastDate: e.target.value || undefined })} /></label>
      {sourceHint('roastDate')}
    </>,
    notes: <label>{m.notes}<textarea value={label.notes} maxLength={400} rows={2} onChange={e => editLabelField('notes', e.target.value)} /></label>,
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

  const statusMessage = status && <p role="status" id={titleId + '-status'} className="small">
    {scan && !label.name.trim() ? m.missingName : status}
  </p>
  const showCloudScan = !form && file && !localOnly
  return <section className="card first-bag" lang={locale} aria-labelledby={titleId}>
    <h2 id={titleId}>{m.title}</h2>
    <input type="file" accept="image/*" capture="environment" hidden ref={capture}
      onChange={e => { select(e.currentTarget.files?.[0]); e.currentTarget.value = '' }} />
    <input type="file" accept="image/*" hidden ref={gallery}
      onChange={e => { select(e.currentTarget.files?.[0]); e.currentTarget.value = '' }} />
    {!form && !photo && <p className="small">{m.photoHint}</p>}
    {photo && <figure className={form ? "first-bag-photo first-bag-photo-reference" : "first-bag-photo"}>
      <figcaption tabIndex={-1} ref={photoCaption} className="small">
        {form ? m.photoForReference : m.photoSelected}
      </figcaption>
      {!previewFailed && <img key={photo.url} src={photo.url} alt={m.photoAlt}
        onError={() => setPreviewFailed(true)} />}
      {previewFailed && <p className="small" role="status">{m.previewFailed}</p>}
    </figure>}
    {showCloudScan && <div className="first-bag-fields">
      <p className="small">{m.uploadNotice}</p>
      {statusMessage}
      <button type="button" className={status ? "btn secondary" : "btn"} aria-disabled={Boolean(busy)} onClick={() => void recognize()}>
        {busy === 'cloud' ? m.scanning : status ? m.retry : m.scan}
      </button>
    </div>}
    {!form && <div className="first-bag-actions">
      <button ref={cameraButton} autoFocus={!!onCancel} type="button" className={file ? "btn secondary" : "btn"} onClick={() => capture.current?.click()} disabled={Boolean(busy)}>
        {file ? m.retake : m.takePhoto}
      </button>
      <button type="button" className={file && status ? "btn" : "btn secondary"} onClick={manual}>{m.manual}</button>
      <button type="button" className="linkBtn first-bag-gallery" onClick={() => gallery.current?.click()} disabled={Boolean(busy)}>{m.gallery}</button>
    </div>}
    {!form && file && <details>
      <summary>{m.noUpload}</summary>
      <p className="small">{m.onDeviceNote}</p>
      <button type="button" className="linkBtn" aria-disabled={Boolean(busy)} onClick={() => void recognizeLocally()}>
        {busy === 'local' ? m.localBusy : localOnly ? m.localRetry : m.localScan}
      </button>
      {localOnly && status && !busy && <button type="button" className="btn secondary" onClick={() => void recognizeLocally(true)}>
        {m.localEnhance}
      </button>}
    </details>}
    {!showCloudScan && statusMessage}
    {!form && file && labelText}
    {!form && (onCancel || file) && <button type="button" className="btn secondary" onClick={cancel}>{m.cancel}</button>}
    {form && <form className={scan ? 'first-bag-fields first-bag-scan' : 'first-bag-fields'} aria-labelledby={titleId} onSubmit={async e => {
      e.preventDefault()
      setHeightTouched(true)
      if (saving) return
      if (!label.name.trim()) {
        nameInput.current?.setCustomValidity(m.requiredName)
        nameInput.current?.reportValidity()
        return
      }
      if (badElevation) {
        const fieldGroup = !scan ? manualFacts.current : !scan.elevationM ? extra.current : null
        if (fieldGroup) fieldGroup.open = true
        heightInput.current?.focus()
        return
      }
      setSaving(true)
      if (await onConfirm({ ...label, elevationM, name: label.name.trim(), origin: label.origin.trim(), notes: label.notes.trim() })) {
        setFirstBagActivity(activityOwner.current, false)
      } else setSaving(false)
    }}>
      <label>{m.name}
        <NameField ref={(node: HTMLInputElement | HTMLTextAreaElement | null) => { nameInput.current = node }} rows={scan ? 1 : undefined}
          aria-describedby={scan ? titleId + '-status' : undefined} value={label.name} required maxLength={labelTargets.name.maxLength}
          onChange={e => { e.currentTarget.setCustomValidity(''); editLabelField('name', e.target.value.replace(/[\r\n]+/g, ' ')) }} />
      </label>
      {labelText}
      {scan ? visible : <details ref={manualFacts}>
        <summary>{m.optional}</summary>
        <div className="first-bag-fields first-bag-bean-facts">
          {fields.origin}{fields.process}{fields.variety}{fields.elevationM}
        </div>
      </details>}
      {(!scan || additional.length > 0) && <details ref={extra}>
        <summary>{scan ? m.more : m.roastNotes}</summary>
        <div className="first-bag-fields">
          {scan ? additional : <>{fields.roastLevel}{fields.roastDate}{fields.notes}</>}
        </div>
      </details>}
      <div className="first-bag-actions">
        <button type="submit" className="btn" disabled={saving}>{m.confirm}</button>
        <button type="button" className="btn secondary" disabled={saving} onClick={cancel}>{m.cancel}</button>
      </div>
      <BeanGlossary facts={{ ...label, elevationM }} locale={locale} />
    </form>}
  </section>
}
