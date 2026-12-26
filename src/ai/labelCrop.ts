export type LabelCrop = { x: number; y: number; w: number; h: number }
export const fullLabelCrop: LabelCrop = { x: 0, y: 0, w: 1, h: 1 }
export const minCropFraction = 0.025
const unit = (n: number) => Math.max(0, Math.min(1, n))

export function cropFromPoints(a: {x:number;y:number}, b: {x:number;y:number}): LabelCrop {
  const x = Math.min(unit(a.x), unit(b.x))
  const y = Math.min(unit(a.y), unit(b.y))
  return { x, y, w: Math.max(unit(a.x), unit(b.x)) - x, h: Math.max(unit(a.y), unit(b.y)) - y }
}

export function validLabelCrop(crop: LabelCrop): boolean {
  return [crop.x, crop.y, crop.w, crop.h].every(Number.isFinite) &&
    crop.x >= 0 && crop.y >= 0 && crop.w >= minCropFraction && crop.h >= minCropFraction &&
    crop.x + crop.w <= 1 + 1e-9 && crop.y + crop.h <= 1 + 1e-9
}

export function cropSource(width:number, height:number, crop: LabelCrop = fullLabelCrop) {
  const rect = validLabelCrop(crop) ? crop : fullLabelCrop
  const x = Math.min(width-1, Math.floor(rect.x * width))
  const y = Math.min(height-1, Math.floor(rect.y * height))
  const right = Math.min(width, Math.max(x + 1, Math.ceil((rect.x + rect.w) * width)))
  const bottom = Math.min(height, Math.max(y + 1, Math.ceil((rect.y + rect.h) * height)))
  return {x,y,width:right-x,height:bottom-y}
}

export type CropGesture = 'draw' | 'move' | 'nw' | 'ne' | 'se' | 'sw'
type Point = { x: number; y: number }

export function adjustCrop(previous: LabelCrop, mode: CropGesture, start: Point, end: Point): LabelCrop {
  if (mode === 'draw') return cropFromPoints(start, end)
  const { x, y, w, h } = previous
  const dx = end.x - start.x, dy = end.y - start.y
  if (mode === 'move') return {
    x: Math.min(1 - w, unit(x + dx)), y: Math.min(1 - h, unit(y + dy)), w, h,
  }
  const left = mode.endsWith('w') ? Math.min(x + w - minCropFraction, unit(x + dx)) : x
  const top = mode.startsWith('n') ? Math.min(y + h - minCropFraction, unit(y + dy)) : y
  const right = mode.endsWith('e') ? Math.max(x + minCropFraction, unit(x + w + dx)) : x + w
  const bottom = mode.startsWith('s') ? Math.max(y + minCropFraction, unit(y + h + dy)) : y + h
  return {x:left, y:top, w:right-left, h:bottom-top}
}
