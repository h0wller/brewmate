import { useEffect, useState } from 'react'
import { readDecision } from '../../brewlog/cupDecision'
import { summarizeWeek } from '../../brewlog/weeklySummary'
import { formatRoute } from '../../route'
import type { BrewLog } from '../../types'

const russianCount = new Intl.PluralRules('ru')
const count = (n: number, one: string, few: string, many: string) => {
  const form = russianCount.select(n)
  return `${n} ${form === 'one' ? one : form === 'few' ? few : many}`
}

export function WeeklySummary({ logs }: { logs: readonly BrewLog[] }) {
  const [now, setNow] = useState(Date.now)
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout>
    const refresh = () => {
      clearTimeout(timer)
      const current = Date.now()
      const nextDay = new Date(current)
      nextDay.setHours(24, 0, 0, 0)
      setNow(current)
      timer = setTimeout(refresh, nextDay.getTime() - current)
    }
    const atMidnight = new Date(now)
    atMidnight.setHours(24, 0, 0, 0)
    timer = setTimeout(refresh, Math.max(0, atMidnight.getTime() - Date.now()))
    window.addEventListener('focus', refresh)
    return () => {
      clearTimeout(timer)
      window.removeEventListener('focus', refresh)
    }
  }, [now])
  const week = summarizeWeek(logs, now, readDecision)
  if (week.cups === 0) return null

  return <section className="card today-weekly" aria-labelledby="today-weekly-title">
    <h2 id="today-weekly-title">Твоя неделя</h2>
    <p className="small">Последние 7 дней</p>
    <p className="today-weekly-counts">{count(week.cups, 'чашка', 'чашки', 'чашек')}
      {week.lots > 0 && <> · {count(week.lots, 'лот', 'лота', 'лотов')}</>}
      {week.repeats > 0 && <> · {week.repeats} к повтору</>}</p>
    {week.lastRepeat && <a className="linkBtn" href={formatRoute({ name: 'entry', id: week.lastRepeat.id })}>
      К повтору: {week.lastRepeat.title}
    </a>}
  </section>
}
