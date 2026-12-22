import { memo } from 'react'
import qr from './cupping/vendor/qrcode.js'
import { COUNT_LABELS } from './sync/pairing'
import type { PairCounts } from './sync/pairing'

export function PairCountsList({ counts, title }: { counts: PairCounts; title: string }) {
  return (
    <div className="pairing-counts-block">
      <h3>{title}</h3>
      <dl className="pairing-counts">
        {COUNT_LABELS.map(([key, label]) => (
          <div key={key}>
            <dt>{label}</dt>
            <dd>{counts[key]}</dd>
          </div>
        ))}
      </dl>
    </div>
  )
}

/* Countdown обновляет родителя каждую секунду; QR перестраивается только при смене ссылки. */
export const PairQr = memo(function PairQr({ value }: { value: string }) {
  const code = qr(0, 'M')
  code.addData(value, 'Byte')
  code.make()
  const size = code.getModuleCount()
  const squares: string[] = []
  for (let row = 0; row < size; row++) {
    for (let col = 0; col < size; col++) {
      if (code.isDark(row, col)) squares.push(`M${col + 4} ${row + 4}h1v1h-1z`)
    }
  }
  return (
    <svg width="220" height="220" viewBox={`0 0 ${size + 8} ${size + 8}`} role="img"
      aria-label="QR-код для подключения второго устройства" shapeRendering="crispEdges">
      <rect width="100%" height="100%" fill="white" />
      <path d={squares.join('')} fill="black" />
    </svg>
  )
})
