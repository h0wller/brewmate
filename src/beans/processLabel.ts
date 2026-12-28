export const BEAN_PROCESSES = [
  ['washed', 'Мытый'],
  ['natural', 'Натуральный'],
  ['honey', 'Хани'],
  ['anaerobic', 'Анаэробная ферментация'],
  ['natural-anaerobic', 'Натуральная анаэробная'],
  ['washed-anaerobic', 'Мытая анаэробная'],
  ['honey-anaerobic', 'Хани с анаэробной ферментацией'],
  ['wet-hull', 'Вет-халл'],
  ['experimental', 'Экспериментальная'],
  ['infused', 'Инфьюз'],
  ['other', 'Другая'],
] as const

export type BeanProcess = typeof BEAN_PROCESSES[number][0]
const labels = new Map<string, string>(BEAN_PROCESSES)

export const isBeanProcess = (value: unknown): value is BeanProcess =>
  typeof value === 'string' && labels.has(value)

export function beanProcessLabel(process: string): string {
  return labels.get(process) ?? process
}

/** Literal user-confirmed text printed on the bag; never a process classification. */
export function readProcessLabelText(value: unknown): string | undefined {
  return typeof value === 'string' && value.length <= 140 && Boolean(value.trim()) && !/[\p{Cc}\p{Cf}\p{Cs}\p{Zl}\p{Zp}]/u.test(value) ? value : undefined
}
