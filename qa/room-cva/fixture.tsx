import { useState } from 'react'
import { createRoot } from 'react-dom/client'
import { CuppingStart } from '../../src/cupping/CuppingStart'
import type { RoomRoster } from '../../src/cupping/roomWorkflow'
import { RoomCvaBallot } from '../../src/cupping/RoomCvaBallot'
import { blankCva, type CvaRecord } from '../../src/cupping/cva'

const names = ['Кения', 'Эфиопия']
const method = location.search === '?103' ? 'sca-103-2024' : 'sca-104-2024'
export function Fixture() {
  const [lots, setLots] = useState(() => names.map((name, i) => ({ ...blankCva(), id: String(i + 1), name })))
  function update(lotId: string, patch: Partial<CvaRecord>) {
    setLots(current => current.map(lot => lot.id === lotId ? { ...lot, ...patch } : lot))
  }
  return <RoomCvaBallot method={method} lots={lots} onChange={update} />
}
export function SetupFixture() {
  const [submitted, submit] = useState<RoomRoster>()
  const [attempted, attempt] = useState(false)
  return <>
    <CuppingStart onSolo={() => undefined} onCreateRoom={async roster => {
      if (!attempted) { attempt(true); throw new Error('test network refusal') }
      submit(roster)
    }} />
    {submitted && <output aria-label="Тестовый запрос">{JSON.stringify(submitted)}</output>}
  </>
}
createRoot(document.getElementById('root')!).render(location.search === '?setup' ? <SetupFixture /> : <Fixture />)
