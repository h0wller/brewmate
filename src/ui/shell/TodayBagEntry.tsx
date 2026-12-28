import { useId, useRef, useState } from 'react'
import { FirstBagEntry } from '../../FirstBagEntry'
import { Icon } from './Icon'
import type { PackageLabel } from '../../ai/packageLabel'

/** The form stays mounted across disclosure and priority changes: its photo,
 * OCR activity, local edits and write guard remain owned by FirstBagEntry. */
export function TodayBagEntry({ primary, onConfirm, compact = false }: {
  primary: boolean
  compact?: boolean
  onConfirm: (label: PackageLabel) => Promise<boolean>
}) {
  const panel = useId()
  const trigger = useRef<HTMLButtonElement>(null)
  const [expanded, setExpanded] = useState(false)
  return <div>
    {!primary && <button type="button" className={compact ? "today-bag-toggle" : "btn secondary"} ref={trigger}
      aria-expanded={expanded} aria-controls={panel}
      onClick={() => {
        setExpanded(!expanded)
        trigger.current?.focus()
      }}>
      {compact && <Icon name={expanded ? 'down' : 'plus'} size={20} />}
      {expanded ? 'Свернуть добавление пачки' : 'Добавить новую пачку'}
    </button>}
    <div id={panel} hidden={!primary && !expanded}
      onFocusCapture={() => { if (primary) setExpanded(true) }}>
      <FirstBagEntry onConfirm={onConfirm} compactEntry={compact} />
    </div>
  </div>
}
