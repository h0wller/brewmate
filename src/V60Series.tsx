import { memo, useState } from 'react'
import { fmtDate } from './brewlog/format'
import { repeatPlanFromLog, type RepeatPlan } from './brewlog/repeatPlan'
import { selectSeries } from './brewlog/series'
import type { BeanProfile, BrewLog } from './types'
import { V60Report } from './V60Report'
import { openReportSnapshot, type ReportSnapshot } from './brewlog/reportSnapshot'

const parameter = { doseG: 'Доза', tempC: 'Температура', grind: 'Помол' }

function cupDate(cup: BrewLog) {
  return Number.isFinite(cup.startedAt) && cup.startedAt > 0 ? fmtDate(cup.startedAt) : 'Без даты'
}

// The local verdict changes without replacing the journal entries.
// Recompute on a verdict change, but not on each keystroke in the notes.
export const V60Series = memo(function V60Series({ log, history, beans, onRepeat }: {
  log: BrewLog
  history: BrewLog[]
  beans: BeanProfile[]
  decisionRevision: number
  onRepeat: (cup: BrewLog, plan: RepeatPlan, seriesFrom: BrewLog) => string | undefined
}) {
  const [error, setError] = useState<string>()
  const [report, setReport] = useState<ReportSnapshot>()
  const openReport = () => {
    const snapshot = openReportSnapshot(log)
    if (!snapshot) {
      setError('Не удалось подтвердить актуальную серию. Обновите журнал перед открытием отчёта.')
      return
    }
    setError(undefined)
    setReport(snapshot)
  }
  const series = selectSeries(log, history)
  if (!series) return null

  const { groups, excluded, candidate, choices, field } = series
  const count = groups.reduce((sum, group) => sum + group.cups.length, 0)
  const proposed = candidate && groups.find(group => group.cups.some(cup => cup.log.id === candidate.id))
  const plan = candidate && repeatPlanFromLog(candidate)

  return (
    <details className="log-view-disclosure">
      <summary><span>Серия V60</span> · <span className="small">Сравнимы {count} из {count + excluded.length}</span></summary>
      <div className="log-view-disclosure-body">
        {field && <strong>{parameter[field]} по плану</strong>}
        {groups.map(group => <div key={group.value}>
          <b>{group.value}</b> · «Повторить» — {group.repeats} из {group.cups.length}{group.cups.some(cup => cup.decision === 'Не повторять') && ` · «Не повторять» — ${group.cups.filter(cup => cup.decision === 'Не повторять').length}`}
        </div>)}

        {choices ? <>
          <div>{series.mixedVotes ? 'Отметки одного варианта противоречивы. Предпочтительный план не определён. Выберите план для проверки.' : 'У одного варианта больше отметок «Повторить», у другого выше их доля. Одной удачной чашки мало для вывода. Выберите план для проверки.'}</div>
          {choices.map(choice => {
            const selected = repeatPlanFromLog(choice.log)
            return selected && <button key={choice.value} type="button" className="btn secondary"
              onClick={() => setError(onRepeat(choice.log, selected, log))}>
              Открыть план · {choice.value}
            </button>
          })}
        </> : candidate && proposed && plan ? <>
          <div>Проверить завтра · <b>{proposed.value}</b> по чашке от {cupDate(candidate)}.</div>
          <div className="small">{groups.length === 1
            ? 'Пока есть только один вариант. Для сравнения нужна проба с одним изменением.'
            : proposed.repeats === 1
              ? 'Пока один выбор «Повторить». Проверьте этот план ещё раз.'
              : 'У этого плана больше всего отметок «Повторить».'} Причину вкуса по этим отметкам определить нельзя.</div>
          <button type="button" className="btn secondary" onClick={() => setError(onRepeat(candidate, plan, log))}>
            Открыть план на завтра
          </button>
        </> : <div>{groups.length < 2
          ? 'Для сравнения нужна проба с одним изменением. Запишите воду и выберите вердикт.'
          : groups.some(group => group.repeats)
            ? 'Несколько вариантов набрали одинаковое число отметок «Повторить». Проверьте один из этих вариантов ещё раз.'
            : 'Пока нет отметок «Повторить». После следующей пробы выберите вердикт.'}</div>}

        {error && <div role="alert" className="small">{error}</div>}
        {count > 0 && <div className="log-view-finding">
          <b>Сравнимые чашки</b>
          <ul className="extraction-history" aria-label="Сравнимые чашки">
            {groups.flatMap(group => group.cups.map(({ log: cup, decision }) =>
              <li key={cup.id}>{cupDate(cup)} · {group.value} · {decision}</li>))}
          </ul>
        </div>}
        {excluded.length > 0 && <div className="log-view-finding">
          <b>Исключены · {excluded.length}</b>
          <ul className="extraction-history" aria-label="Исключены">
            {excluded.map(({ log: cup, reason }) =>
              <li key={cup.id}>{cupDate(cup)} · {reason}</li>)}
          </ul>
        </div>}
        {count > 1 && <div className="small">Совпадают записи о воде. Одинаковый химический состав не подтверждён.</div>}
        <button type="button" className="btn secondary" onClick={openReport}>Отчёт для печати · PDF</button>
        {report && <V60Report snapshot={report} beans={beans} onClose={() => setReport(undefined)} />}
      </div>
    </details>
  )
})
