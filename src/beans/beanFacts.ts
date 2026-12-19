export interface BeanElevationM {
  min: number
  max: number
}

export function readBeanElevation(value: unknown): BeanElevationM | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return
  const { min, max } = value as Record<string, unknown>
  if (typeof min !== 'number' || typeof max !== 'number' ||
      !Number.isInteger(min) || !Number.isInteger(max) ||
      min < 0 || max < min || max > 5000) return
  return { min, max }
}

export function parseBeanElevation(text: string): BeanElevationM | undefined {
  const match = /^(\d{1,4})(?:\s*[-–—]\s*(\d{1,4}))?(?:\s*(?:м|m))?$/iu.exec(text.trim())
  if (!match) return
  return readBeanElevation({ min: Number(match[1]), max: Number(match[2] ?? match[1]) })
}

export function formatBeanElevation(value: unknown): string {
  const elevation = readBeanElevation(value)
  if (!elevation) return ''
  return elevation.min === elevation.max ? String(elevation.min) : `${elevation.min}–${elevation.max}`
}
