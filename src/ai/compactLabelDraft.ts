import { EMPTY_PACKAGE_LABEL, type PackageLabel } from './packageLabel'
import { localLabelFields } from './localLabelText'

/** Only readable, literal OCR values are draft suggestions. No corrections invented. */
const readable = (s: string) => {
  const text = s.trim()
  const letters = text.match(/\p{L}/gu)?.length ?? 0
  return letters >= 2 && letters / Math.max(text.replace(/\s/gu, '').length, 1) >= 0.65 &&
    !/[^\p{L}\p{N}\s.,'’()\-–—/]/u.test(text)
}

export function compactLabelDraft(text: string, purpose: 'facts' | 'title' = 'facts', trustedLines?: string[]): PackageLabel {
  if (purpose === 'title') {
    // Only the user can designate a single line as the lot title.
    const line = text.trim().replace(/^\|[ \t]+|[ \t]+\|$/g,'')
    return { ...EMPTY_PACKAGE_LABEL, name: line.length <= 120 && (line.match(/\p{L}/gu)?.length ?? 0) >= 3 && !/[\r\n]/.test(line) && readable(line) ? line : '' }
  }
  const parsed = localLabelFields(text)
  const draft = { ...parsed }
  const distinct = (keys: string) => [...new Set([...text.matchAll(new RegExp(
    `^(?:${keys})[^\\S\\r\\n]*[:：][^\\S\\r\\n]*([^\\r\\n]+)$`, 'gimu'
  ))].map(row => row[1].trim()).filter(Boolean))]
  const roast = distinct('roast level|roast|степень обжарки|обжарка')
  if (roast.length === 1) {
    const value = roast[0].toLowerCase()
    if (/^(?:light|светл(?:ая|ый|ое))$/u.test(value)) draft.roastLevel = 'light'
    else if (/^(?:medium|средн(?:яя|ий|ее))$/u.test(value)) draft.roastLevel = 'medium'
    else if (/^(?:dark|т[её]мн(?:ая|ый|ое))$/u.test(value)) draft.roastLevel = 'dark'
  }
  const notes = distinct('notes|tasting notes|flavou?r notes|ноты|дескрипторы|вкус|заметки')
  if (notes.length === 1 && notes[0].length <= 400 && readable(notes[0])) draft.notes = notes[0]

  // Names and literal labelled facts with obvious OCR debris are not inserted.
  for (const field of ['name', 'origin', 'variety'] as const) {
    const value = draft[field]
    if (value && !readable(value) && !(field === 'variety' && /^\p{L}{1,8}\d{1,5}$/u.test(value))) {
      if (field === 'variety') delete draft.variety
      else draft[field] = ''
    }
  }
  // A country + named variety + lot heading is a recognisable *name* pattern.
  // It is not proof of separate origin/variety facts. Never synthesise them.
  // A marketing heading is not a lot name.
  if (/^(?:limited edition|special edition|specialty coffee|лимитированная серия)$/iu.test(draft.name)) draft.name = ''
  const explicitName = /^\s*(?:name|coffee name|название)[^\S\r\n]*(?:[:：–—]|-(?=[^\S\r\n]))/imu.test(text)
  if (!explicitName) {
    // A single plausible heading among short fragments can be a logo.
    const fragments = text.split(/\r?\n/).filter(row => row.trim() && (row.match(/\p{L}/gu)?.length ?? 0) < 3)
    if (fragments.length >= 2 || (trustedLines && !trustedLines.includes(draft.name))) draft.name = ''
    // An isolated short OCR token (e.g. a logo fragment) is not reliable evidence
    // of a lot name. Explicitly labelled short names still remain editable.
    if (/^\p{L}{1,4}$/u.test(draft.name.trim())) draft.name = ''

    const headings = [...new Set(text.split(/\r?\n/u).map(s => s.trim().replace(/^[‚‘’“”"'•=–—-]+\s*/u, '')).filter(s =>
      /^(?:колумбия|colombia|эфиопия|ethiopia|руанда|rwanda|кения|kenya|панама|panama)\s+(?:гейша|gesha|geisha|бурбон|bourbon|типика|typica)\s+\p{L}[\p{L}\s'-]{2,}$/iu.test(s) &&
      s.length <= 120 && readable(s)))]
    if (headings.length === 1) draft.name = headings[0]
  }
  return { ...EMPTY_PACKAGE_LABEL, ...draft }
}

export function mergeLabelDraft(current: PackageLabel, draft: PackageLabel, touched: ReadonlySet<keyof PackageLabel>): PackageLabel {
  const next = { ...current }
  const fill = <K extends keyof PackageLabel>(key: K) => {
    if (!touched.has(key) && !current[key] && draft[key]) next[key] = draft[key]
  }
  for (const field of Object.keys(draft) as (keyof PackageLabel)[]) fill(field)
  return next
}

/** The provenance lives only in the unsaved form, never in saved bean facts. */
export type LabelReview = { label: PackageLabel; fromOcr: ReadonlySet<keyof PackageLabel> }
export const emptyLabelReview = (): LabelReview => ({ label: EMPTY_PACKAGE_LABEL, fromOcr: new Set() })

export function editLabelReview(review: LabelReview, patch: Partial<PackageLabel>): LabelReview {
  const fromOcr = new Set(review.fromOcr)
  for (const field of Object.keys(patch) as (keyof PackageLabel)[]) fromOcr.delete(field)
  return { label: { ...review.label, ...patch }, fromOcr }
}

export function mergeLabelReview(review: LabelReview, draft: PackageLabel, touched: ReadonlySet<keyof PackageLabel>): LabelReview {
  const label = mergeLabelDraft(review.label, draft, touched)
  const fromOcr = new Set(review.fromOcr)
  for (const field of Object.keys(draft) as (keyof PackageLabel)[]) {
    if (label[field] !== review.label[field] && label[field]) fromOcr.add(field)
  }
  return { label, fromOcr }
}

/** A replacement image is a new source. Never mix its facts with the previous photo. */
export function replaceLabelPhoto(review: LabelReview, touched: ReadonlySet<keyof PackageLabel>): LabelReview {
  const label = { ...review.label }
  for (const field of review.fromOcr) {
    if (touched.has(field)) continue
    if (field === 'name' || field === 'origin' || field === 'notes') label[field] = ''
    else delete label[field]
  }
  return { label, fromOcr: new Set() }
}

/** A confirmed literal must not inherit a previous, unconfirmed OCR classification. */
export function clearUnconfirmedProcess(review: LabelReview, touched: ReadonlySet<keyof PackageLabel>, confirmed: ReadonlySet<keyof PackageLabel>): LabelReview {
  return review.fromOcr.has('process') && !touched.has('process') && !confirmed.has('process')
    ? editLabelReview(review, { process: undefined }) : review
}
