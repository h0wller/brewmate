import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { ScaleField } from './ScaleField'
import { scaleSteps } from './scaleSteps'

const noop = () => undefined
const count = (html: string, needle: string) => html.split(needle).length - 1

describe('scaleSteps', () => {
  it('lists every stepped value from min to max without floating-point drift', () => {
    expect(scaleSteps(6, 10, 0.25)).toHaveLength(17)
    expect(scaleSteps(6, 10, 0.25)).toEqual(expect.arrayContaining([6, 6.25, 8.5, 10]))
    expect(scaleSteps(6, 10, 0.25).every(Number.isFinite)).toBe(true)
    expect(scaleSteps(0, 10, 0.5)).toHaveLength(21)
    expect(scaleSteps(0, 10, 0.5).at(-1)).toBe(10)
    expect(scaleSteps(1, 9, 1)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9])
  })

  it('refuses ranges that would produce no usable options', () => {
    expect(() => scaleSteps(10, 6, 0.25)).toThrow()
    expect(() => scaleSteps(0, 10, 0)).toThrow()
    expect(() => scaleSteps(0, 10, -1)).toThrow()
    expect(() => scaleSteps(Number.NaN, 10, 1)).toThrow()
  })
})

describe('ScaleField', () => {
  it('offers a labelled "not rated" option plus one option per step', () => {
    const html = renderToStaticMarkup(
      <ScaleField label="Интенсивность: Вкус" min={0} max={15} value={null} onChange={noop} />,
    )
    expect(count(html, '<option')).toBe(17)
    // Server markup marks the chosen option explicitly.
    expect(html).toContain('<option value="" selected="">Не оценено</option>')
    expect(html).toContain('<option value="15">15</option>')
    const selectId = /<select[^>]* id="([^"]+)"/.exec(html)?.[1]
    expect(selectId).toBeTruthy()
    expect(html).toContain(`<label class="cp-scale-label" for="${selectId}">Интенсивность: Вкус</label>`)
  })

  it('uses quarter-point option values that round-trip to the stored number', () => {
    const html = renderToStaticMarkup(
      <ScaleField label="Аромат" min={6} max={10} step={0.25} value={8.5} onChange={noop} />,
    )
    expect(html).toContain('value="8.5"')
    expect(html).toContain('>8,5</option>')
    expect(count(html, '<option')).toBe(18)
  })

  it('marks an unrated scale and places the marker from the rated value', () => {
    const blank = renderToStaticMarkup(<ScaleField label="Аромат" min={6} max={10} step={0.25} value={null} onChange={noop} />)
    expect(blank).toContain('data-rated="false"')
    expect(blank).not.toContain('data-rated="true"')
    const rated = renderToStaticMarkup(<ScaleField label="Аромат" min={6} max={10} step={0.25} value={8} onChange={noop} />)
    expect(rated).toContain('data-rated="true"')
    expect(rated).toContain('--cp-pos:50%')
  })

  it('keeps a stored value that is off the current grid visible instead of blanking it', () => {
    const html = renderToStaticMarkup(<ScaleField label="Аромат" min={6} max={10} step={0.25} value={7.3} onChange={noop} />)
    expect(html).toContain('data-rated="true"')
    expect(html).toContain('<option value="7.3" selected="">7,3</option>')
  })

  it('keeps a hidden context prefix out of the visible label but in the accessible name', () => {
    const html = renderToStaticMarkup(
      <ScaleField label="Вкус" prefix="Качество:" min={1} max={9} value={7} onChange={noop} hint="Шкала от 1 до 9" />,
    )
    expect(html).toContain('<span class="cp-vh">Качество: </span>Вкус</label>')
    expect(html).toContain('Шкала от 1 до 9')
  })
})
