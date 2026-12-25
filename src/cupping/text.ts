// Russian plural forms for counted nouns.
export type Plural = readonly [one: string, few: string, many: string]

export function plural(count: number, [one, few, many]: Plural): string {
  const mod10 = Math.abs(count) % 10
  const mod100 = Math.abs(count) % 100
  if (mod10 === 1 && mod100 !== 11) return one
  if (mod10 >= 2 && mod10 <= 4 && (mod100 < 12 || mod100 > 14)) return few
  return many
}

/** Scores and scale steps as the user reads them: comma decimals, no trailing zeros. */
export const fmt = (value: number) => value.toLocaleString('ru-RU', { maximumFractionDigits: 2 })
