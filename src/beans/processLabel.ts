const labels = new Map([
  ['washed', 'Мытый'],
  ['natural', 'Натуральный'],
  ['honey', 'Хани'],
  ['anaerobic', 'Анаэробная ферментация'],
])

export function beanProcessLabel(process: string): string {
  return labels.get(process) ?? process
}
