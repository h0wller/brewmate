import { useId, useRef, useState } from 'react'
import { FirstBagEntry } from '../../FirstBagEntry'
import type { PackageLabel } from '../../ai/packageLabel'

/** The form stays mounted across disclosure and priority changes: its photo,
 * OCR activity, local edits and write guard remain owned by FirstBagEntry. */
export function TodayBagEntry({ primary, onConfirm }: {
  primary: boolean
  onConfirm: (label: PackageLabel) => Promise<boolean>
}) {
  const panel = useId()
  const trigger = useRef<HTMLButtonElement>(null)
  const [expanded, setExpanded] = useState(false)
  return <div>
    {!primary && <button type="button" className="btn secondary" ref={trigger}
      aria-expanded={expanded} aria-controls={panel}
      onClick={() => {
        setExpanded(!expanded)
        trigger.current?.focus()
      }}>
      {expanded ? 'Свернуть добавление пачки' : 'Добавить новую пачку'}
    </button>}
    <div id={panel} hidden={!primary && !expanded}
      onFocusCapture={() => { if (primary) setExpanded(true) }}>
      <FirstBagEntry onConfirm={onConfirm} />
    </div>
  </div>
}
