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
