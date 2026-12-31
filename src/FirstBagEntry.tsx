import { useCallback, useEffect, useId, useRef, useState } from 'react'
import { BEAN_PROCESSES } from './beans/processLabel'
import { VarietalOptions } from './beans/VarietalOptions'
import { LabelCropEditor } from './beans/LabelCropEditor'
import { inspectExperimentalImage } from './ai/experimentalImageAdmission'
import { type LabelCrop, fullLabelCrop, validLabelCrop } from './ai/labelCrop'
import { BeanElevationField } from './beans/BeanElevationField'
import { formatBeanElevation, parseBeanElevation } from './beans/beanFacts'
import { type PackageLabel } from './ai/packageLabel'
import { manualCountryTextFromScan } from './ai/localLabelText'
import { emptyLabelReview, editLabelReview, mergeLabelReview, replaceLabelPhoto } from './ai/compactLabelDraft'
import { englishProcessLabels, firstBagMessages, previewLocale } from './i18n/firstBagMessages'
import { setFirstBagActivity } from './pwa/firstBagActivity'
import './firstBag.css'
import { Icon } from './ui/shell/Icon'
import type { ExperimentalChoice } from './ai/paddleLabelExperiment'
import { qrBeanName, type QrClassification } from './ai/qr/classify'

export function FirstBagEntry({ onConfirm, onCancel, compactEntry = false }: {
  onConfirm: (label: PackageLabel) => Promise<boolean>
  onCancel?: () => void
  compactEntry?: boolean
}) {
  const locale = previewLocale(window.location.search)
  const en = locale === 'en'
  const m = firstBagMessages[locale]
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
  const [open, setOpen] = useState(false)
  const [review, setReview] = useState(emptyLabelReview)
  const label = review.label
  const [elevationText, setElevationText] = useState('')
  const [nameTouched, setNameTouched] = useState(false)
  const [heightTouched, setHeightTouched] = useState(false)
  const [photo, setPhoto] = useState<{ file: File; url: string } | null>(null)
  const [previewFailed, setPreviewFailed] = useState(false)
  const [editingPhoto, setEditingPhoto] = useState(false)
  const [crop, setCrop] = useState<LabelCrop | undefined>()
  const [busy, setBusy] = useState(false)
  const [saving, setSaving] = useState(false)
  const saveLock = useRef(false)
  const [experimentalRaw,setExperimentalRaw] = useState<string|null>(null)
  const [experimentalFresh,setExperimentalFresh] = useState(false)
  const [experimentalTitleOnly,setExperimentalTitleOnly] = useState(false)
  const raw = experimentalRaw
  const [status, setStatus] = useState('')
  const [scanned, setScanned] = useState(false)
  const [experimental, setExperimental] = useState<ExperimentalChoice[]>([])
  const qrReadPhoto = useRef<File | null>(null)
  const [qrResults, setQrResults] = useState<QrClassification[]>([])
  const qrNames = [...new Set(qrResults.map(qrBeanName).filter((name):name is string=>Boolean(name)))]
  const qrName = qrNames.length===1 && qrResults.filter(item=>item.kind.startsWith('coffeejson')).length===1 ? qrNames[0] : undefined
  const [copyState, setCopyState] = useState<'idle' | 'done' | 'failed'>('idle')

  useEffect(() => () => { generation.current++; run.current?.abort(); setFirstBagActivity(owner.current, false) }, [])
  useEffect(() => () => { if (photo) URL.revokeObjectURL(photo.url) }, [photo])

  const start = () => {
    setFirstBagActivity(owner.current, true)
    setOpen(true)
  }
  const stopScan = useCallback(() => {
    generation.current++
    run.current?.abort()
    run.current = null
    setBusy(false)
  }, [])
  useEffect(() => {
    const interrupt = (event: PageTransitionEvent) => {
      // A frozen page may retain a pending native image decode indefinitely.
      // Invalidate only the active scan; keep the photo and confirmed fields.
      if (!event.persisted || !run.current) return
      stopScan()
      setStatus(en ? 'Scan interrupted. Retry or enter manually.' : 'Чтение прервано. Повтори или введи данные вручную.')
    }
    window.addEventListener('pagehide', interrupt)
    window.addEventListener('pageshow', interrupt)
    return () => {
      window.removeEventListener('pagehide', interrupt)
      window.removeEventListener('pageshow', interrupt)
    }
  }, [en, stopScan])
  const reset = () => {
    stopScan()
    touched.current.clear()
    setNameTouched(false)
    setReview(emptyLabelReview())
    setElevationText('')
    setHeightTouched(false)
    setPhoto(null)
    qrReadPhoto.current=null; setQrResults([])
    setPreviewFailed(false)
    setEditingPhoto(false)
    setCrop(undefined)
    setExperimental([]); setExperimentalRaw(null)
    setStatus('')
    setScanned(false)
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
    setPreviewFailed(false)
    setEditingPhoto(false)
    setCrop(undefined)
    setExperimental([]); setExperimentalRaw(null)
    setScanned(false)
    setStatus('')
    setCopyState('idle')
    setPhoto(null)
    qrReadPhoto.current=null; setQrResults([])
    const request=generation.current
    const admission=await inspectExperimentalImage(file)
    if(request!==generation.current)return
    if(!admission.ok){setStatus(admission.reason==='bytes'||admission.reason==='dimensions'?(en?'Photo is too large. Try a smaller JPEG/PNG or enter manually.':'Фото слишком большое. Попробуй меньший JPEG/PNG или ручной ввод.'):(en?'Choose a static JPEG or PNG, or enter manually.':'Выбери обычный JPEG или PNG либо введи данные вручную.'));return}
    setPhoto({ file, url: URL.createObjectURL(file) })
  }
  const update = (patch: Partial<PackageLabel>) => {
    if(Object.hasOwn(patch,'name'))setNameTouched(true)
    for (const key of Object.keys(patch) as (keyof PackageLabel)[]) touched.current.add(key)
    setReview(prev => editLabelReview(prev, patch))
  }
  const scanPaddle = async (region: LabelCrop | null | undefined = crop,titleOnly=false,enhanced=false) => {
    if (!photo || run.current || saveLock.current || region && !validLabelCrop(region)) return
    const prior = enhanced && !experimentalTitleOnly && experimentalFresh && experimentalRaw ? {text:experimentalRaw,choices:experimental} : undefined
    const request = ++generation.current
    const controller = new AbortController()
    run.current = controller
    setBusy(true); setScanned(true); setExperimental([]); setExperimentalFresh(false); setExperimentalRaw(null); setCopyState('idle'); setStatus('')
    try {
      // Admit the original before decoding, cropping or optional enhancement.
      const admission=await inspectExperimentalImage(photo.file)
      if(request!==generation.current)return
      if(!admission.ok){
        setStatus(admission.reason==='bytes'||admission.reason==='dimensions'
          ? (en?'Photo is too large. Try a smaller JPEG/PNG or enter details manually.':'Фото слишком большое. Попробуй меньший JPEG/PNG или ручной ввод.')
          : (en?'Local scanning accepts static JPEG or PNG. Choose another photo or enter details manually.':'Распознавание принимает обычный JPEG или PNG. Выбери другое фото или введи данные вручную.'))
        return
      }
      // A QR belongs to the original photo, not to OCR crop/enhancement.
      // Failed QR recognition never blocks the normal OCR or manual entry.
      if(qrReadPhoto.current!==photo.file) {
        try {
          const {readLabelQr}=await import('./ai/qr/readLabelQr')
          if(request!==generation.current)return
          const codes=await readLabelQr(photo.file,admission,controller.signal)
          if(request!==generation.current)return
          qrReadPhoto.current=photo.file; setQrResults(codes)
        } catch { if(request!==generation.current)return }
      }
      // First scan uses the original. Crop/enhancement is a deliberate second pass.
      let input = photo.file
      if (region||enhanced) {
        const { prepareLocalLabelImage, prepareEnhancedLocalLabelImage, prepareSelectedTitleImage } = await import('./ai/localLabelImage')
        if (request !== generation.current) return
        const selectedTitle = titleOnly && region && !enhanced
        const data = selectedTitle ? await prepareSelectedTitleImage(photo.file, region)
          : await (enhanced?prepareEnhancedLocalLabelImage:prepareLocalLabelImage)(photo.file, region??undefined)
        if (request !== generation.current) return
        const bytes = Uint8Array.from(atob(data.slice(data.indexOf(',') + 1)), char => char.charCodeAt(0))
        input = new File([bytes], selectedTitle?'label-title.png':enhanced?'label-enhanced.png':'label-crop.jpg', { type: selectedTitle||enhanced?'image/png':'image/jpeg' })
      }
      const module = await import('./ai/paddleLabelExperiment')
      if (request !== generation.current) return
      const result = await module.scanExperimentalLabel(input, controller.signal,titleOnly)
      if (request !== generation.current) return
      const choices=prior?module.mergePaddleChoices(prior.choices,result.choices):result.choices
      const text=prior&&prior.text!==result.text?(prior.text+'\n\n'+(en?'Enhanced read:':'Усиленное чтение:')+'\n'+result.text).slice(0,8000):result.text
      setCopyState('idle'); setExperimentalRaw(text); setExperimentalFresh(true); setExperimentalTitleOnly(titleOnly)
      setExperimental(choices)
      setStatus(choices.some(choice=>choice.patch) ? (en ? 'Review the suggestions. Nothing was filled automatically.' : 'Проверь предложения. Поля не заполнены автоматически.') : (en?'No reliable suggestions. Select a line or enter details manually.':'Не нашёл надёжных данных. Выдели строку или введи данные вручную.'))
    } catch {
      if (request === generation.current) {
        if(prior){setExperimental(prior.choices);setExperimentalRaw(prior.text);setExperimentalFresh(true)}
        setStatus(en ? 'Scan unavailable. Retry or enter manually.' : 'Распознавание недоступно. Повтори или введи данные вручную.')
      }
    } finally {
      if (request === generation.current) { run.current=null; setBusy(false) }
    }
  }
  const selectCrop = (region: LabelCrop) => {
    const full = region.x === fullLabelCrop.x && region.y === fullLabelCrop.y && region.w === fullLabelCrop.w && region.h === fullLabelCrop.h
    // A selected crop changes the evidence scope even if decoding fails
    // or the user stops the scan. Already confirmed fields are kept.
    setExperimental([]); setExperimentalRaw(null)
    setCopyState('idle'); setScanned(false)
    setCrop(full ? undefined : region)
    setEditingPhoto(false)
    return full ? null : region
  }
  const applyExperimental = (choice: ExperimentalChoice) => {
    if (!choice.patch || busy || saving || touched.current.has(choice.field) || label[choice.field] || choice.field==='elevationM' && elevationText.trim()) return
    const edited = new Set(touched.current)
    setReview(previous => mergeLabelReview(previous, {...previous.label,...choice.patch}, edited))
    if (choice.patch.elevationM) setElevationText(formatBeanElevation(choice.patch.elevationM))
    setExperimental(previous => previous.filter(item => item.field !== choice.field))
  }
  const manualCountryText = !busy && !experimentalTitleOnly && experimentalFresh && experimentalRaw && !label.origin.trim() && !touched.current.has('origin') && !experimental.some(item=>item.field==='origin')
    ? manualCountryTextFromScan(experimentalRaw) : undefined
  const elevationM = parseBeanElevation(elevationText)
  const badElevation = Boolean(elevationText.trim() && !elevationM)
  const brief = [
    label.process && (en ? englishProcessLabels[label.process] : BEAN_PROCESSES.find(([key]) => key === label.process)?.[1]),
    label.variety,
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
        onRead={(region, titleOnly) => { void scanPaddle(selectCrop(region),titleOnly) }} />}
      {photo && !editingPhoto && <div className="compact-bag-photo">
        {previewFailed && !status && <p className="small">{en ? 'Could not preview the photo.' : 'Не удалось показать фото.'}</p>}
        {!previewFailed && <button type="button" ref={cropButton} className="compact-bag-photo-view" disabled={busy || saving}
          aria-label={en ? 'Crop photo' : 'Обрезать фото'} onClick={() => setEditingPhoto(true)}>
          <img src={photo.url} alt={m.photoAlt} onError={() => setPreviewFailed(true)} />
          <span>{en ? 'Crop photo' : 'Обрезать фото'}</span>
        </button>}
        <div className="compact-bag-photo-controls">
          <button type="button" className="btn secondary" disabled={busy || saving} onClick={() => void scanPaddle()}>
              {busy ? m.localBusy : scanned || status ? m.localRetry : m.localScan}
          </button>
          {!scanned&&!busy&&<p className="small">{en?'On-device scanning. First use may download about 39 MB.':'Распознавание на устройстве. При первом запуске около 39 МБ.'}</p>}
        </div>
        {busy ? <button type="button" className="linkBtn compact-bag-photo-secondary" onClick={() => { stopScan(); setStatus('') }}>{en ? 'Stop scanning' : 'Остановить чтение'}</button>
            : <div className="compact-bag-inline compact-bag-photo-secondary">
              <button type="button" className="linkBtn" disabled={saving} onClick={() => capture.current?.click()}>{m.retake}</button>
              <button type="button" className="linkBtn" disabled={saving} onClick={() => gallery.current?.click()}>{m.gallery}</button>
              <button type="button" className="linkBtn" disabled={saving} onClick={() => { stopScan(); clearPhotoReview(); setPhoto(null); qrReadPhoto.current=null; setQrResults([]); setCrop(undefined); setExperimental([]); setExperimentalRaw(null); setScanned(false); setStatus('') }}>{en ? 'Remove' : 'Убрать'}</button>
            </div>}
      </div>}
      {photo && !editingPhoto && !busy && scanned && <button type="button" className="linkBtn compact-bag-enhance" disabled={saving} onClick={() => void scanPaddle(crop,false,true)}>{m.localEnhance}</button>}
      {photo && !editingPhoto && !busy && qrResults.length>0 && <section aria-label={en?'QR on the bag':'QR с упаковки'} className="compact-bag-details">
        <details>
          <summary>{en?'QR data':'Данные QR'} ({qrResults.length})</summary>
          <p className="small">{en?'Unverified data. QR does not fill fields automatically; links open only on your action.':'Непроверенные данные. QR не заполняет поля автоматически; ссылки открываются только по твоему действию.'}</p>
          {qrName && !label.name.trim() && !nameTouched && <div>
            <p className="small">{en?'Check this name against the bag:':'Сверь название с пачкой:'} <bdi>{qrName}</bdi></p>
            <button type="button" className="chip" disabled={saving} onClick={()=>{if(!touched.current.has('name')&&!label.name.trim())update({name:qrName})}}>{en?'Use this name':'Использовать название'}</button>
          </div>}
          {qrResults.map((item,index)=><div key={index}>
            <p className="small">{item.kind.startsWith('coffeejson')?'CoffeeJSON':item.kind==='https-link'?(en?'HTTPS link':'HTTPS-ссылка'):item.kind==='unsafe-link'?(en?'Unsafe link':'Небезопасная ссылка'):(en?'Other data':'Другие данные')}</p>
            {item.host && <p className="first-bag-field-source">{item.host}</p>}
            {item.error && <p className="small">{en?'Cannot safely interpret this QR.':item.error}</p>}
            <div className="first-bag-label-raw" tabIndex={0} role="region" aria-label={en?'Original QR text':'Исходный текст QR'}><bdi>{item.raw}</bdi></div>
            {item.url && !item.error && <a className="linkBtn" href={item.url} target="_blank" rel="noopener noreferrer">{en?'Open unverified link':'Открыть непроверенную ссылку'}</a>}
          </div>)}
        </details>
      </section>}
      {!busy && experimental.length>0 && <section aria-label={en ? 'OCR suggestions' : 'Распознанные данные'} className="compact-bag-details">
        <p className="small">{en ? 'Select only values you can verify on the label.' : 'Выбирай только то, что видно на этикетке.'}</p>
        {experimental.map((choice,index)=><div key={index}><small>{choice.originKind==='region' ? (en?'Region on the bag':'Регион с пачки') : ({name:m.name,origin:m.origin,variety:m.variety,process:m.process,roastDate:m.roastDate,roastLevel:m.roast,notes:m.notes,elevationM:en?'Elevation':'Высота'})[choice.field]}</small>
          {choice.patch && !label[choice.field] && !touched.current.has(choice.field) && !(choice.field==='elevationM'&&elevationText.trim()) ? <button type="button" className="chip" disabled={saving} onClick={()=>applyExperimental(choice)}>{choice.literal}</button> : <p>{choice.literal} · {en?'Review manually':'Проверь вручную'}</p>}
          <small>{choice.evidence}</small></div>)}
      </section>}
      {status && <p role="status" className="compact-bag-status small">{status}</p>}
      <fieldset className="compact-bag-inputs" disabled={saving}><label>{m.name}<input ref={nameInput} value={label.name} required maxLength={120} autoComplete="off" placeholder={en ? 'e.g. Colombia Geisha' : 'Например, Колумбия Гейша'}
        onChange={e => { e.currentTarget.setCustomValidity(''); update({ name: e.target.value }) }} /></label>
      <label>{m.origin}<input ref={originInput} value={label.origin} maxLength={160} placeholder={en ? 'Optional' : 'Необязательно'}
        onChange={e => update({ origin: e.target.value })} /></label>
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
