/** Mass fraction passing one known mesh. Not D50, optical calibration, or a full PSD. */
export type SieveMassInput = { mesh: string; sample: string; passed: string; retained: string }
export type SieveMassResult = { meshUm: number; sampleMg: number; passedMg: number; retainedMg: number; percent: number }

// Parse to exact thousandths of the entered unit; never silently round balance.
function thousandths(raw: string): number | null {
  const match = /^(\d+)(?:[.,](\d{1,3}))?$/.exec(raw.trim())
  if (!match) return null
  const value = Number(match[1]) * 1000 + Number((match[2] ?? '').padEnd(3, '0'))
  return Number.isSafeInteger(value) ? value : null
}

export function measureSieveMass(input: SieveMassInput): { result: SieveMassResult } | { error: string } {
  const mesh = thousandths(input.mesh), sample = thousandths(input.sample)
  const passed = thousandths(input.passed), retained = thousandths(input.retained)
  if (mesh === null || mesh <= 0) return { error: 'Укажи размер ячейки сита больше нуля.' }
  if (sample === null || sample <= 0) return { error: 'Укажи исходную массу больше нуля.' }
  if (passed === null || retained === null) return { error: 'Укажи обе массы после просеивания, включая ноль.' }
  const recovered = passed + retained
  if (!Number.isSafeInteger(recovered)) return { error: 'Сумма масс слишком велика для расчёта.' }
  if (recovered !== sample) {
    const grams = (mg: number) => (Math.abs(mg) / 1000).toLocaleString('ru-RU', { maximumFractionDigits: 3, useGrouping: false })
    const difference = recovered - sample
    return { error: `Сумма не совпадает с исходной: возвращено ${grams(recovered)} г, разница ${difference > 0 ? '+' : '−'}${grams(difference)} г. Проверь остатки в сите и точность взвешивания; доля от исходной массы пока не рассчитывается.` }
  }
  return { result: { meshUm: mesh / 1000, sampleMg: sample, passedMg: passed, retainedMg: retained, percent: passed / sample * 100 } }
}
