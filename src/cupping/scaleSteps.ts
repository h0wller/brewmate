/** Every stepped value of a scale, from min to max, free of floating-point drift. */
export function scaleSteps(min: number, max: number, step: number): number[] {
  if (![min, max, step].every(Number.isFinite) || step <= 0 || max < min) throw new RangeError('Invalid scale range')
  const count = Math.round((max - min) / step)
  return Array.from({ length: count + 1 }, (_, index) => +(min + index * step).toFixed(4))
}
