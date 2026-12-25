import './style.css'
import { brewTime } from '../../src/coffeejson/sharePreview'
import { classifyQrText, type QrClassification } from './classify'
import { decodeAllQr, withTileFallback, type QrDecoderHit } from './decode'
import { inspectImageFile, MAX_IMAGE_PIXELS, type ImageHeaderInfo } from './imageHeader'

type JsQr = (data: Uint8ClampedArray, width: number, height: number) => QrDecoderHit | null

const MAX_SIDE = 1600

function getDecoder(): JsQr {
  const decoder = (globalThis as { jsQR?: JsQr }).jsQR
  if (typeof decoder !== 'function') throw new Error('Локальный декодер QR не загрузился. Обновите страницу.')
  return decoder
}

function element<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  className?: string,
  text?: string,
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag)
  if (className) node.className = className
  if (text !== undefined) node.textContent = text
  return node
}

function shortText(value: string, limit = 140): string {
  const single = value.replace(/\s+/g, ' ').trim()
  return single.length > limit ? single.slice(0, limit - 1) + '…' : single
}

async function imageToPixels(file: File, maxSide: number, header: ImageHeaderInfo): Promise<ImageData> {
  // Never attach an untrusted file/blob URL to the live DOM. The browser
  // image decoder returns pixels only; unsupported images fail closed.
  let bitmap: ImageBitmap
  try {
    bitmap = await createImageBitmap(file)
  } catch {
    throw new Error('Не удалось открыть изображение. Выберите фото в формате, который поддерживает браузер.')
  }
  try {
    const { width: naturalWidth, height: naturalHeight } = bitmap
    if (!naturalWidth || !naturalHeight || naturalWidth * naturalHeight > MAX_IMAGE_PIXELS) {
      throw new Error('Изображение слишком большое или не удалось определить его размер.')
    }
    // EXIF orientation can swap width/height, but must not change the declared area.
    if (!((naturalWidth === header.width && naturalHeight === header.height) ||
          (naturalWidth === header.height && naturalHeight === header.width))) {
      throw new Error('Размер изображения не совпадает с заголовком файла.')
    }
    const scale = Math.min(1, maxSide / Math.max(naturalWidth, naturalHeight))
    const width = Math.max(1, Math.round(naturalWidth * scale))
    const height = Math.max(1, Math.round(naturalHeight * scale))
    const canvas = document.createElement('canvas')
    canvas.width = width
    canvas.height = height
    const context = canvas.getContext('2d', { willReadFrequently: true })
    if (!context) throw new Error('Браузер не смог подготовить изображение.')
    context.drawImage(bitmap, 0, 0, width, height)
    return context.getImageData(0, 0, width, height)
  } finally { bitmap.close() }
}

function previewFacts(classification: QrClassification): HTMLElement | undefined {
  const preview = classification.preview
  if (!preview) return
  const section = element('section', 'qr-preview')
  section.append(element('h3', undefined, 'Данные CoffeeJSON'))
  if (preview.bean) {
    const block = element('div', 'qr-preview-block')
    block.append(element('p', 'qr-preview-name', preview.bean.name))
    const details = [
      preview.bean.roaster,
      preview.bean.origin,
      ...preview.bean.processes,
      ...preview.bean.varietals,
      preview.bean.altitude,
    ].filter(Boolean)
    if (details.length) block.append(element('p', 'qr-preview-meta', details.join(' · ')))
    section.append(block)
  }
  if (preview.recipe) {
    const recipe = preview.recipe
    const block = element('div', 'qr-preview-block')
    block.append(element('p', 'qr-preview-name', recipe.title))
    const facts = [
      recipe.method,
      recipe.coffee ? `Кофе: ${recipe.coffee}` : undefined,
      recipe.water ? `Вода: ${recipe.water}` : undefined,
      recipe.temp ? `Температура: ${recipe.temp}` : undefined,
      recipe.grind ? `Помол: ${recipe.grind}` : undefined,
      recipe.finish === undefined ? undefined : `Окончание: ${brewTime(recipe.finish)}`,
    ].filter((value): value is string => !!value)
    if (facts.length) block.append(element('p', 'qr-preview-meta', facts.join(' · ')))
    section.append(block)
  }
  if (preview.recipeCount > 1) {
    section.append(element('p', 'hint', `В документе ${preview.recipeCount} рецептов; показан один.`))
  }
  if (preview.beanCount > 1 && !preview.bean) {
    section.append(element('p', 'hint', `В документе ${preview.beanCount} записей зерна; связь с рецептом не указана.`))
  }
  section.append(element('p', 'hint', 'Данные только прочитаны из QR. Журнал и рецепты BrewMate не меняются.'))
  return section
}

function renderDetail(container: HTMLElement, classification: QrClassification) {
  container.replaceChildren()
  const header = element('div', 'qr-detail-head')
  header.append(element('span', `qr-kind qr-kind-${classification.kind}`, classification.label))
  if (classification.host) header.append(element('span', 'qr-host', classification.host))
  container.append(header)

  const facts = previewFacts(classification)
  if (facts) container.append(facts)
  if (classification.error) container.append(element('p', 'qr-error', classification.error))

  if (classification.url) {
    const link = element(
      'a',
      'action',
      classification.kind === 'coffeejson-link'
        ? 'Открыть CoffeeJSON в новой вкладке'
        : 'Открыть HTTPS-ссылку в новой вкладке',
    )
    link.href = classification.url
    link.target = '_blank'
    link.rel = 'noopener noreferrer'
    container.append(link)
    container.append(element('p', 'hint', 'Ссылка не проверена. Открывайте только если доверяете адресу.'))
  } else if (classification.kind === 'unsafe-link') {
    container.append(element('p', 'hint', 'Активная ссылка не создаётся.'))
  } else if (classification.kind === 'text') {
    container.append(element('p', 'hint', 'Это не ссылка и не CoffeeJSON.'))
  }

  const disclosure = element('details', 'qr-raw-details')
  disclosure.append(element('summary', undefined, 'Исходный текст QR-кода'))
  const raw = element('pre', 'qr-raw')
  raw.textContent = classification.raw
  raw.tabIndex = 0
  raw.setAttribute('aria-label', 'Исходный текст QR-кода')
  disclosure.append(raw)
  container.append(disclosure)
}

function renderResults(
  list: HTMLElement,
  detail: HTMLElement,
  items: QrClassification[],
) {
  list.replaceChildren()
  detail.replaceChildren()
  if (!items.length) return
  const multiple = items.length > 1
  const fieldset = element('fieldset', 'qr-list')
  fieldset.append(element('legend', undefined, multiple ? 'Выберите нужный код' : 'Найденный код'))
  items.forEach((item, index) => {
    const option = element('label', 'qr-option')
    option.dataset.kind = item.kind
    const radio = element('input')
    radio.type = 'radio'
    radio.name = 'qr-choice'
    radio.value = String(index)
    radio.checked = !multiple
    option.append(radio)
    const body = element('span', 'qr-option-body')
    body.append(element('span', `qr-kind qr-kind-${item.kind}`, item.label))
    const summary = item.preview
      ? [item.preview.bean?.name, item.preview.recipe?.title].filter(Boolean).join(' · ')
      : item.kind === 'coffeejson-link' ? item.host : undefined
    body.append(element('span', 'qr-payload', shortText(summary || item.raw, 90)))
    option.append(body)
    fieldset.append(option)
    radio.addEventListener('change', () => {
      if (radio.checked) renderDetail(detail, item)
    })
  })
  list.append(fieldset)
  if (multiple) {
    detail.append(element('p', 'hint', 'Выберите один из найденных кодов, чтобы увидеть данные и действия.'))
  } else {
    renderDetail(detail, items[0])
  }
}

function init() {
  const input = document.querySelector<HTMLInputElement>('#photo')
  const preview = document.querySelector<HTMLCanvasElement>('#preview')
  const status = document.querySelector<HTMLElement>('#status')
  const list = document.querySelector<HTMLElement>('#results')
  const detail = document.querySelector<HTMLElement>('#selected')
  if (!input || !preview || !status || !list || !detail) return

  let runId = 0
  const clearPreview = () => {
    preview.hidden = true
    preview.width = 0
    preview.height = 0
  }

  input.addEventListener('change', async () => {
    const file = input.files?.[0]
    const run = ++runId
    list.replaceChildren()
    detail.replaceChildren()
    clearPreview()
    if (!file) {
      status.dataset.kind = 'idle'
      status.textContent = 'Фото ещё не выбрано.'
      return
    }

    status.dataset.kind = 'loading'
    status.textContent = 'Ищу QR-коды на фото…'

    try {
      const header = await inspectImageFile(file)
      if (run !== runId) return
      const pixels = await imageToPixels(file, MAX_SIDE, header)
      if (run !== runId) return
      preview.width = pixels.width
      preview.height = pixels.height
      const context = preview.getContext('2d')
      if (!context) throw new Error('Браузер не смог показать изображение.')
      context.putImageData(pixels, 0, 0)
      preview.hidden = false
      const found = decodeAllQr(pixels, withTileFallback(getDecoder()))
      if (run !== runId) return
      if (!found.length) {
        status.dataset.kind = 'empty'
        status.textContent = 'QR-код не найден. Попробуйте переснять упаковку ближе, без блика и сильного наклона.'
        return
      }
      const classified = await Promise.all(found.map(item => classifyQrText(item.text)))
      if (run !== runId) return
      renderResults(list, detail, classified)
      status.dataset.kind = 'success'
      status.textContent = classified.length === 1
        ? 'Найден 1 QR-код.'
        : `Найдено QR-кодов: ${classified.length}.`
    } catch (error) {
      if (run !== runId) return
      list.replaceChildren()
      detail.replaceChildren()
      clearPreview()
      status.dataset.kind = 'error'
      status.textContent = error instanceof Error ? error.message : 'Не удалось обработать фото.'
    }
  })

  window.addEventListener('pagehide', () => {
    runId++
    // A cached document can return after its in-flight scan was invalidated.
    // Do not leave a loading status with no active scan, or block reselecting
    // the same file. Completed results remain readable on back navigation.
    if (status.dataset.kind !== 'loading') return
    input.value = ''
    list.replaceChildren()
    detail.replaceChildren()
    clearPreview()
    status.dataset.kind = 'idle'
    status.textContent = 'Обработка фото прервана. Выберите фото снова.'
  })
}

init()
