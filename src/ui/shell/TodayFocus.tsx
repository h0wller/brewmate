import { useRef } from 'react'
import { LivingEnsoCue } from '../../companion/LivingEnsoCue'

/** One real next action, using the existing assistant rather than a second character. */
export function TodayFocus({ title, detail, scene }: { title: string; detail: string; scene: string }) {
  const anchor = useRef<HTMLDivElement>(null)
  return <>
    <div className="today-focus" ref={anchor} data-enso-hero="" data-enso-cue="">
      <h2 data-enso-target="">{title}</h2>
      <p>{detail}</p>
    </div>
    <LivingEnsoCue anchor={anchor} scene={scene} enabled stay />
  </>
}
