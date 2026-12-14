export const CVA_SECTIONS = [
  'Аромат сухого кофе', 'Аромат напитка', 'Вкус', 'Послевкусие',
  'Кислотность', 'Сладость', 'Тактильность',
] as const

export const CVA_DEFECTS = { potato: 'Картофельный', mold: 'Плесневый', phenolic: 'Фенольный' } as const
export type CvaDefect = keyof typeof CVA_DEFECTS

export interface CvaRecord {
  id: string
  name: string
  intensity: (number | null)[]
  descriptors: string[]
  tags: string[][]
  roast: string
  quality: (number | null)[]
  uneven: boolean[]
  defective: boolean[]
  defect: CvaDefect | ''
  reviewed: boolean
  descriptiveNotes: string
  affectiveNotes: string
}

export function blankCva(): CvaRecord {
  return {
    id: '', name: '', intensity: Array(7).fill(null), descriptors: Array(7).fill(''),
    tags: [[], [], [], []], roast: '', quality: Array(8).fill(null), uneven: Array(5).fill(false), defective: Array(5).fill(false),
    defect: '', reviewed: false, descriptiveNotes: '', affectiveNotes: '',
  }
}

export function validScale(x: unknown, min: number, max: number): x is number {
  return typeof x === 'number' && Number.isInteger(x) && x >= min && x <= max
}

export function affectiveScore(d: CvaRecord): number | null {
  if (!d.reviewed || d.quality.length !== 8 || d.uneven.length !== 5 || d.defective.length !== 5) return null
  let sum = 0
  for (const n of d.quality) {
    if (!validScale(n, 1, 9)) return null
    sum += n
  }
  const defective = d.defective.filter(Boolean).length
  if (defective && !Object.hasOwn(CVA_DEFECTS, d.defect)) return null
  if (defective < 5 && d.defective.some((flag, i) => flag && !d.uneven[i])) return null
  // SCA-104-2024 §5.5. Compute in units of 1/64 point before quarter-point rounding.
  return Math.round((3376 + 42 * sum - 128 * d.uneven.filter(Boolean).length - 256 * defective) / 16) / 4
}

export const CVA_STORAGE = 'brewmate.cva.103-104.v1'
export function readCva(raw: string | null): CvaRecord[] {
  if (raw === null) return []
  const data: unknown = JSON.parse(raw)
  if (!Array.isArray(data)) throw new Error('Invalid CVA list')
  const list = (v: unknown, n: number, valid: (x: unknown) => boolean) =>
    Array.isArray(v) && v.length === n && v.every(valid)
  const str = (x: unknown) => typeof x === 'string'
  const flag = (x: unknown) => typeof x === 'boolean'
  if (data.some(d => !d || typeof d.id !== 'string' || !d.id.trim() || !str(d.name) ||
    !list(d.intensity, 7, x => x === null || validScale(x, 0, 15)) ||
    !list(d.quality, 8, x => x === null || validScale(x, 1, 9)) ||
    !list(d.descriptors, 7, str) || !str(d.roast) ||
    !list(d.tags, 4, x => Array.isArray(x) && x.every(str)) || !list(d.uneven, 5, flag) || !list(d.defective, 5, flag) ||
    !flag(d.reviewed) || !str(d.descriptiveNotes) || !str(d.affectiveNotes) ||
    !(d.defect === '' || Object.hasOwn(CVA_DEFECTS, d.defect)))) throw new Error('Invalid CVA record')
  if (new Set(data.map(d => d.id)).size !== data.length) throw new Error('Duplicate CVA ID')
  return data
}
