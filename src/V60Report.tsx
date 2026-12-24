import { useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { formatBeanElevation } from './beans/beanFacts'
import { beanProcessLabel } from './beans/processLabel'
import { decisions } from './brewlog/cupDecision'
import type { CupSeries } from './brewlog/series'
import { cupFacts, FIELD_LABEL, NOT_RECORDED, num, reportDate, seriesConclusion, validTime } from './brewlog/seriesReport'
import { grinderLabel } from './grinders/grind'
import { SIZE_LABEL } from './grinders/size'
import type { BeanProfile, BrewLog } from './types'
import { fmt } from './useBrewTimer'
import { planValue, repeatPlanFromLog } from './brewlog/repeatPlan'
import { waterSnapshot } from './water/profiles'
import { WATER_TDS_BAND_LABEL } from './water/tds'
import { EXTRACTION_HISTORY_CHANGED } from './extraction/history'
import { EXTRACTION_RECORDS_KEY } from './extraction/storedHistoryReader'
import './v60Report.css'

// Exact raw witness for the visible report and the print-button boundary.
const reportWitness = () => {
  try {
    return {
      journal: localStorage.getItem('brewmate.logs.v1'),
      deleted: localStorage.getItem('brewmate.deleted.v1'),
      measurements: localStorage.getItem(EXTRACTION_RECORDS_KEY),
    }
  } catch { return null }
}
type ReportWitness = ReturnType<typeof reportWitness>
const sameJournal = (a: ReportWitness, b: ReportWitness) =>
  !!a && !!b && a.journal === b.journal && a.deleted === b.deleted

function Facts({ rows }: { rows: [string, string | undefined][] }) {
  return <dl>{rows.map(([label, value]) =>
    <div key={label}><dt>{label}</dt><dd>{typeof value === 'string' && value.trim() ? value : NOT_RECORDED}</dd></div>)}</dl>
}

function CupRecord({ cup, title, status }: { cup: BrewLog; title: string; status: [string, string] }) {
  const facts = cupFacts(cup)
  return <article className="v60-report-cup">
    <h3>{title}<span>{reportDate(cup.startedAt)}</span></h3>
    <Facts rows={[status]} />
    <h4>Измерения</h4>
    <Facts rows={[['Время по таймеру', facts.time], ['Последнее показание весов', facts.mass]]} />
    {!facts.measurements.length && <p className="v60-report-note">TDS и фактические массы не записаны; EY не рассчитан.</p>}
    {facts.measurements.map((measurement, i) => <div className="v60-report-measurement" key={i}>
      {facts.measurements.length > 1 && <h4>Замер {i + 1}</h4>}
      <Facts rows={[['TDS напитка', measurement.tds], ['Фактическая сухая доза', measurement.dryDose],
        ['Масса напитка', measurement.beverageMass], ['Экстракция (EY)', measurement.ey]]} />
    </div>)}
    {facts.note && <p className="v60-report-note">{facts.note}</p>}
    <h4>Вкус · по отметкам пользователя</h4>
    <Facts rows={[['Оценка', facts.rating], ['Вкус', facts.taste], ['Решение', facts.decision]]} />
    {facts.notes && <p className="v60-report-quote">{facts.notes}</p>}
  </article>
}

export function V60Report({ series, beans, onClose }: { series: CupSeries; beans: BeanProfile[]; onClose: () => void }) {
  const { root, field, groups, excluded } = series
  const [created] = useState(Date.now)
  const [initialWitness] = useState(reportWitness)
  const [journalChanged, setJournalChanged] = useState(false)
  const [reviewMeasurements, setReviewMeasurements] = useState(false)
  const [, refreshMeasurements] = useState(0)
  const renderedWitness = reportWitness()
  const journalStale = journalChanged || !sameJournal(initialWitness, renderedWitness)
  const print = () => {
    const current = reportWitness()
    // A write can precede its storage notification. Never use a stale
    // rendered measurement as the basis for this app-triggered print.
    if (!sameJournal(initialWitness, current)) {
      setJournalChanged(true)
      refreshMeasurements(value => value + 1)
      return
    }
    if (current?.measurements !== renderedWitness?.measurements) {
      setReviewMeasurements(true)
      refreshMeasurements(value => value + 1)
      return
    }
    if (!journalStale) {
      setReviewMeasurements(false)
      window.print()
    }
  }
  const heading = useRef<HTMLHeadingElement>(null)

  const bean = beans.find(item => item.id === root.beanId)
  const beanName = [root.beanName, bean?.name].find(name => typeof name === 'string' && name.trim()) || 'Зерно не указано'
  const count = groups.reduce((sum, group) => sum + group.cups.length, 0)
  const water = waterSnapshot(root.waterSnapshot)
  const conclusion = seriesConclusion(series)
  const planFact = (cup: BrewLog, field: 'doseG'|'waterG'|'tempC', unit: string) => planValue(cup, field, unit) ?? NOT_RECORDED
  const cupValue = (cup: BrewLog) =>
    `доза ${planFact(cup, 'doseG', ' г')} · ${planFact(cup, 'tempC', ' °C')} · помол ${cup.grind?.setting || NOT_RECORDED}`
  const conditions: [string, string | undefined][] = [
    ['Метод', 'V60'],
    ...(field === 'doseG' ? [] : [['Доза кофе', planFact(root, 'doseG', ' г')] as [string, string]]),
    ['Вода', planFact(root, 'waterG', ' г')],
    ...(field === 'tempC' ? [] : [['Температура воды', planFact(root, 'tempC', ' °C')] as [string, string]]),
    ['Кофемолка', [grinderLabel(root.grind), root.grind?.grinder?.label].filter((x, i, all) => x && all.indexOf(x) === i).join(' · ')],
    ...(field === 'grind' ? [] : [['Настройка помола', root.grind?.setting] as [string, string | undefined]]),
    ['Крупность', root.grind?.size && SIZE_LABEL[root.grind.size]],
    ['Профиль воды', water?.name],
    ['GH по профилю', num(water?.gh, ' мг/л CaCO₃')],
    ['Щёлочность по профилю', num(water?.alkalinity, ' мг/л CaCO₃')],
    ['TDS воды по профилю', num(water?.tds, ' мг/л')],
    ...(root.waterTdsBand ? [['Категория TDS', WATER_TDS_BAND_LABEL[root.waterTdsBand]] as [string, string]] : []),
  ]
  const steps = repeatPlanFromLog(root)?.steps ?? []
  const stepEnds = steps.reduce<number[]>((ends, step) => [...ends, (ends.at(-1) ?? 0) + step.duration], [])
  const starts = [...groups.flatMap(group => group.cups.map(cup => cup.log)), ...excluded.map(x => x.log)]
    .map(cup => cup.startedAt).filter(validTime)
  const period = starts.length ? `${reportDate(Math.min(...starts))} — ${reportDate(Math.max(...starts))}` : 'без даты'
  const variantTables = Array.from({ length: Math.ceil(groups.length / 2) }, (_, i) => groups.slice(i * 2, i * 2 + 2))

  useEffect(() => {
    const opener = document.activeElement as HTMLElement | null
    const scroll = window.scrollY
    const title = document.title
    // The browser proposes document.title as the PDF file name.
    document.title = `BrewMate V60 ${beanName} ${new Date(created).toLocaleDateString('sv-SE')}`
    window.scrollTo(0, 0)
    heading.current?.focus({ preventScroll: true })
    return () => {
      document.title = title
      // The app is shown again only after the portal leaves the page.
      requestAnimationFrame(() => {
        window.scrollTo(0, scroll)
        opener?.focus({ preventScroll: true })
      })
    }
  }, [beanName, created])

  useEffect(() => {
    const escape = (event: KeyboardEvent) => { if (event.key === 'Escape') onClose() }
    document.addEventListener('keydown', escape)
    return () => document.removeEventListener('keydown', escape)
  }, [onClose])

  // The series/plan is the snapshot opened by the user. Sidecar-only updates
  // can refresh its per-cup measurements. Journal changes can invalidate
  // membership and conclusions, so require a fresh report before printing.
  useEffect(() => {
    const refresh = () => refreshMeasurements(value => value + 1)
    const storage = (event: StorageEvent) => {
      if (event.key === null || event.key === 'brewmate.logs.v1' || event.key === 'brewmate.deleted.v1') {
        setJournalChanged(true)
        refresh()
      } else if (event.key === EXTRACTION_RECORDS_KEY) refresh()
    }
    window.addEventListener('storage', storage)
    window.addEventListener(EXTRACTION_HISTORY_CHANGED, refresh)
    return () => {
      window.removeEventListener('storage', storage)
      window.removeEventListener(EXTRACTION_HISTORY_CHANGED, refresh)
    }
  }, [])

  return createPortal(
    <main className="v60-report" data-bmux="" data-theme="system" lang="ru">
      <style>{'@page { size: A4; margin: 14mm; @bottom-right { content: counter(page) " / " counter(pages); font: 8pt sans-serif; } }'}</style>
      <nav className="v60-report-bar" aria-label="Отчёт">
        <button type="button" className="btn secondary" onClick={onClose}>← К чашке</button>
        <button type="button" className="btn" disabled={journalStale} onClick={print}>Печать / PDF</button>
      </nav>
      {journalStale && <p role="alert" className="v60-report-note">Журнал изменился. Чашки и вывод отчёта могли измениться. Закройте отчёт и откройте заново перед печатью.</p>}
      {!journalStale && reviewMeasurements && <p role="status" className="v60-report-note">Замеры обновились. Проверьте отчёт перед печатью.</p>}

      <header>
        <p className="v60-report-kicker">BrewMate · Протокол серии V60</p>
        <h1 tabIndex={-1} ref={heading}>{beanName}</h1>
        <p>Чашки: {period}.
          Отчёт составлен {reportDate(created)}.</p>
        <Facts rows={[['Сопоставимых чашек', `${count} из ${count + excluded.length}`], ['Исключено', String(excluded.length)],
          ['Изменённая переменная', field ? FIELD_LABEL[field] : 'нет']]} />
      </header>

      <section className="v60-report-verdict">
        <h2>Вывод</h2>
        <p><strong>{conclusion.preferred ? `Предпочтение по отметкам: ${conclusion.preferred}` : 'Победитель не определён'}</strong></p>
        <p>{conclusion.text} Слепой протокол не подтверждён; причину вкуса отметки не доказывают.</p>
      </section>

      <section>
        <h2>Зерно</h2>
        <Facts rows={[['Лот', beanName], ['Дата обжарки', root.beanRoastDate]]} />
        {bean && <>
          <h4>По карточке зерна на момент отчёта</h4>
          <Facts rows={[['Происхождение', bean.origin], ['Разновидность', bean.variety],
            ['Обработка', bean.process && beanProcessLabel(bean.process)],
            ['Высота', formatBeanElevation(bean.elevationM) && formatBeanElevation(bean.elevationM) + ' м']]} />
        </>}
      </section>

      <section>
        <h2>{count ? 'Неизменные условия' : 'Исходный план'}</h2>
        <p className="v60-report-note">Значения из плана и записей чашек, не показания приборов.</p>
        <Facts rows={conditions} />
        {steps.length > 0 ? <table>
          <caption>Проливы по плану</caption>
          <thead><tr><th scope="col">Интервал</th><th scope="col">Вода к концу</th><th scope="col">Действие</th></tr></thead>
          <tbody>{steps.map((step, i) => <tr key={i}>
            <td>{fmt(stepEnds[i] - step.duration)}–{fmt(stepEnds[i])}</td>
            <td>{num(step.pourTo, ' г')}</td><td>{step.note || `Шаг ${i + 1}`}</td>
          </tr>)}</tbody>
        </table> : <p className="v60-report-note">Шаги плана отсутствуют или неполны.</p>}
      </section>

      <section>
        <h2>Изменённая переменная</h2>
        <p>{field
          ? `${FIELD_LABEL[field]}. В исходном плане: ${field === 'grind' ? root.grind?.setting : num(root[field], field === 'doseG' ? ' г' : ' °C')}.`
          : count ? 'Нет: сопоставимые чашки заварены по одному плану.' : 'Не определена.'}</p>
        {variantTables.map((variants, index) => <table key={index}>
          <caption>Решения по вариантам{variantTables.length > 1 ? ` · ${index + 1} из ${variantTables.length}` : ''}</caption>
          <thead><tr><th scope="col">Решение</th>{variants.map(group => <th scope="col" key={group.value}>{group.value}</th>)}</tr></thead>
          <tbody>
            {[...decisions].reverse().map(d => <tr key={d}><th scope="row">{d}</th>
              {variants.map(group => <td key={group.value}>{group.cups.filter(cup => cup.decision === d).length}</td>)}</tr>)}
            <tr><th scope="row">Всего чашек</th>{variants.map(group => <td key={group.value}>{group.cups.length}</td>)}</tr>
          </tbody>
        </table>)}
      </section>

      {count > 0 && <section>
        <h2>Сопоставимые чашки · {count}</h2>
        {groups.flatMap(group => group.cups.map(cup => ({ ...cup, value: group.value })))
          .sort((a, b) => a.log.startedAt - b.log.startedAt)
          .map(({ log, value }, i) => <CupRecord key={log.id} cup={log} title={`Чашка ${i + 1}`}
            status={field ? [FIELD_LABEL[field], value] : ['Вариант', value]} />)}
      </section>}

      <section>
        <h2>Исключения · {excluded.length}</h2>
        {excluded.length === 0 && <p>Исключённых чашек нет.</p>}
        {excluded.map(({ log, reason }, i) => <CupRecord key={log.id} cup={log} title={`Исключение ${i + 1}: ${reason}`}
          status={['План чашки', cupValue(log)]} />)}
      </section>

      <footer>
        <p>«Не измерено» означает, что записи нет; ноль вместо неё не подставляется.
          Совпадение записей о воде не подтверждает одинаковый химический состав.</p>
      </footer>
    </main>, document.body)
}
