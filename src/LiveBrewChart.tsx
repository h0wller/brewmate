import type { BrewStep } from './types'
import { planPoints } from './brewlog/curve'
import type { LiveTrace, LiveTraceStatus } from './brewlog/liveTrace'

const W = 320, H = 92, LEFT = 38, RIGHT = 7, TOP = 12, BOTTOM = 22

type Point = { t: number; g: number }
const minute = (seconds: number) => {
  const s = Math.floor(seconds)
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`
}

function LivePlot({ segments, plan = [], tMax, rate = false }: {
  segments: Point[][]
  plan?: Point[]
  tMax: number
  rate?: boolean
}) {
  const values = [...segments.flat(), ...plan].map(p => p.g)
  const min = Math.min(0, ...values)
  const max = Math.max(1, ...values)
  const x = (t: number) => LEFT + t / tMax * (W - LEFT - RIGHT)
  const y = (g: number) => TOP + (max - g) / (max - min) * (H - TOP - BOTTOM)
  const path = (points: Point[]) => points.map((p, i) =>
    `${i ? 'L' : 'M'}${x(p.t).toFixed(2)} ${y(p.g).toFixed(2)}`).join(' ')
  const actual = segments.map(path).filter(Boolean).join(' ')
  const label = rate ? 'Изменение массы по времени' : 'Масса по времени'
  const unit = rate ? 'г/с' : 'г'
  return <svg className="live-plot" viewBox={`0 0 ${W} ${H}`} role="img" aria-label={label}>
    <path d={`M${LEFT} ${TOP} V${H - BOTTOM} H${W - RIGHT}`} className="live-axis" />
    {min < 0 && <path d={`M${LEFT} ${y(0)} H${W - RIGHT}`} className="live-axis" />}
    <text x={LEFT - 4} y={TOP + 4} textAnchor="end">{Number(max.toFixed(1))}</text>
    <text x={LEFT - 4} y={H - BOTTOM + 4} textAnchor="end">{Number(min.toFixed(1))}</text>
    <text x={LEFT} y={H - 5}>0:00</text>
    <text x={W - RIGHT} y={H - 5} textAnchor="end">{minute(tMax)}</text>
    <text x={W - RIGHT} y={TOP + 3} textAnchor="end">{unit}</text>
    {plan.length > 0 && <path d={path(plan)} className="live-plan" data-testid="live-mass-plan" />}
    {actual && <path d={actual} className="live-fact" data-testid={rate ? 'live-flow-fact' : 'live-mass-fact'} />}
    {segments.filter(s => s.length === 1).map(([p], i) => <circle key={i} cx={x(p.t)} cy={y(p.g)} r="2" className="live-dot" />)}
  </svg>
}

export function LiveBrewChart({ steps, elapsed, trace, current, restored, paused }: {
  steps: BrewStep[]
  elapsed: number
  trace: LiveTrace
  current: LiveTraceStatus
  paused?: boolean
  restored?: boolean
}) {
  const mass = trace.segments
  const flow = mass.flatMap(segment => {
    const groups: Point[][] = []
    let current: Point[] = []
    for (const point of segment) {
      if (point.rate === null) {
        if (current.length) groups.push(current)
        current = []
      } else current.push({ t: point.t, g: point.rate })
    }
    if (current.length) groups.push(current)
    return groups
  })
  const plan = steps.every(s => Number.isFinite(s.duration) && s.duration >= 0 && Number.isFinite(s.pourTo))
    ? planPoints(steps) : []
  const tMax = Math.max(1, elapsed, plan.at(-1)?.t ?? 0, ...mass.map(s => s.at(-1)?.t ?? 0))
  return <section className="live-brew-chart" aria-label="Живая кривая">
    <h2>Живая кривая</h2>
    <div className="live-chart-caption">
      <strong>Масса: {current.g === null ? '—' : `${current.g.toFixed(1)} г`}</strong>
      <span className="live-legend">Пунктир — план · линия — весы</span>
    </div>
    <LivePlot segments={mass} plan={plan} tMax={tMax} />
    <div className="live-chart-caption">
      <strong>Изменение массы: {current.rate === null ? '—' : `${current.rate.toFixed(1)} г/с`}</strong>
    </div>
    <LivePlot segments={flow} tMax={tMax} rate />
    <p className="live-legend">{paused ? 'На паузе: кривая не записывается' : !current.fresh ? 'Нет свежих данных' : current.rate === null ? 'Недостаточно данных' : 'По последним 1–3 с'}.
      {' '}Изменение массы на весах, не сила струи и не обязательно скорость заливки.</p>
    {restored && <p className="live-legend">После восстановления здесь только новые наблюдения. Ранние точки остаются в черновике чашки.</p>}
    {trace.trimmed && <p className="live-legend">Самые ранние точки не показаны.</p>}
  </section>
}
