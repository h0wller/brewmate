import { decodeSharePreview, readSharePreview } from '../../coffeejson/sharePreview'
import type { SharePreview } from '../../coffeejson/sharePreview'

export type QrKind = 'https-link' | 'coffeejson-link' | 'coffeejson-doc' | 'unsafe-link' | 'text'

export interface QrClassification {
  kind: QrKind
  label: string
  raw: string
  url?: string
  host?: string
  preview?: SharePreview
  error?: string
}

const MAX_URL_LENGTH = 2000
const hasControlCharacters = (value: string) => [...value].some(char => {
  const code = char.charCodeAt(0)
  return code < 32 || code === 127
})
const URL_SCHEME = /^[A-Za-z][A-Za-z0-9+.-]*:/

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : 'Не удалось разобрать данные.'
}

function classifyDocument(trimmed: string): QrClassification | undefined {
  if (!trimmed.startsWith('{') || trimmed.length > 100_000) return
  let doc: unknown
  try { doc = JSON.parse(trimmed) } catch { return }
  if (!doc || typeof doc !== 'object' || Array.isArray(doc)) return
  if (!('coffeejson' in doc)) return
  try {
    return { kind: 'coffeejson-doc', label: 'CoffeeJSON', raw: trimmed, preview: { original: trimmed, ...readSharePreview(doc) } }
  } catch (error) {
    return { kind: 'coffeejson-doc', label: 'CoffeeJSON', raw: trimmed, error: errorMessage(error) }
  }
}

/* Классификация только читает строку и существующий CoffeeJSON-декодер.
   Сетевых запросов и переходов здесь нет: ссылку открывает пользователь. */
export async function classifyQrText(text: string): Promise<QrClassification> {
  const trimmed = text.trim()
  const document = classifyDocument(trimmed)
  if (document) return document

  if (URL_SCHEME.test(trimmed)) {
    let url: URL | undefined
    try { url = new URL(trimmed) } catch { /* ниже вернём безопасный отказ */ }
    if (!/^https:\/\//i.test(trimmed) || !url || url.protocol !== 'https:' || !url.hostname || url.username || url.password ||
      trimmed.length > MAX_URL_LENGTH || hasControlCharacters(text)) {
      return {
        kind: 'unsafe-link',
        label: 'Небезопасная ссылка',
        raw: text,
        error: 'Ссылка не открыта: разрешены только HTTPS-адреса без логина и пароля.',
      }
    }
    if (url.pathname === '/r' && url.searchParams.has('d')) {
      if (url.searchParams.getAll('d').length !== 1) {
        return {
          kind: 'coffeejson-link',
          label: 'CoffeeJSON',
          raw: text,
          host: url.host,
          error: 'В ссылке CoffeeJSON должен быть ровно один документ.',
        }
      }
      try {
        const preview = await decodeSharePreview(url.search)
        return { kind: 'coffeejson-link', label: 'CoffeeJSON', raw: text, url: url.href, host: url.host, preview }
      } catch (error) {
        return {
          kind: 'coffeejson-link',
          label: 'CoffeeJSON',
          raw: text,
          host: url.host,
          error: errorMessage(error),
        }
      }
    }
    return { kind: 'https-link', label: 'HTTPS-ссылка', raw: text, url: url.href, host: url.host }
  }

  if (trimmed.startsWith('//')) {
    return {
      kind: 'unsafe-link',
      label: 'Небезопасная ссылка',
      raw: text,
      error: 'Ссылка без HTTPS не открывается.',
    }
  }

  return { kind: 'text', label: 'Другие данные', raw: text }
}

/** Only a literal unique bean name in supported CoffeeJSON may be offered.
 * The preview's placeholder and selected recipe are never treated as identity. */
export function qrBeanName(item: QrClassification): string | undefined {
  if (!item.preview || item.error || item.preview.beanCount !== 1) return
  try {
    const doc = JSON.parse(item.preview.original) as { beans?: unknown[] }
    if (!Array.isArray(doc.beans) || doc.beans.length !== 1) return
    const bean = doc.beans[0]
    if (!bean || typeof bean !== 'object' || !('name' in bean) || typeof bean.name !== 'string') return
    const name=bean.name.trim()
    if (!name || name.length>120 || hasControlCharacters(name) || /[\u202a-\u202e\u2066-\u2069]/u.test(name)) return
    return name
  } catch { return }
}
