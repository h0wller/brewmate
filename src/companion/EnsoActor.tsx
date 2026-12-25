import { useEffect, useId, useRef, useState } from 'react'
import type { EnsoGesture } from './ensoGesture'
import { ensoGaze } from './ensoGesture'
import './ensoActor.css'

/** Decorative only: the existing native Companion button owns focus and activation.
 * All motion is time-based; pointer frames run only when input arrives. */
export function EnsoActor({ enabled, quiet, open, busy, gesture, savedCupSequence, sceneKey }: {
  enabled: boolean; quiet: boolean; open: boolean; busy: boolean; gesture: EnsoGesture; savedCupSequence: number; sceneKey: string
}) {
  const rootRef = useRef<HTMLSpanElement>(null)
  const reactionRef = useRef<HTMLSpanElement>(null)
  const [pageVisible, setPageVisible] = useState(false)
  const [inView, setInView] = useState(() => typeof IntersectionObserver === 'undefined')
  const [reduced, setReduced] = useState(true)
  const lastSignal = useRef({ gesture: gesture.epoch, savedCup: savedCupSequence, sceneKey })
  const playing = useRef<Animation | null>(null)
  const allowMotion = enabled && !quiet && pageVisible && inView && !reduced

  useEffect(() => {
    const element = rootRef.current
    if (!element) return
    const media = window.matchMedia('(prefers-reduced-motion: reduce)')
    const updateMotion = () => setReduced(media.matches)
    const updateVisibility = () => setPageVisible(!document.hidden)
    updateMotion()
    updateVisibility()
    media.addEventListener('change', updateMotion)
    document.addEventListener('visibilitychange', updateVisibility)
    let observer: IntersectionObserver | undefined
    if (typeof IntersectionObserver !== 'undefined') {
      observer = new IntersectionObserver(([entry]) => setInView(entry.isIntersecting))
      observer.observe(element)
    }
    return () => {
      observer?.disconnect()
      media.removeEventListener('change', updateMotion)
      document.removeEventListener('visibilitychange', updateVisibility)
    }
  }, [])

  useEffect(() => {
    const element = rootRef.current
    if (!element) return
    let frame = 0, resetTimer: ReturnType<typeof setTimeout> | undefined
    let point: { x: number; y: number } | undefined
    const reset = () => {
      if (frame) cancelAnimationFrame(frame)
      frame = 0
      if (resetTimer !== undefined) clearTimeout(resetTimer)
      point = undefined
      element.style.removeProperty('--enso-look-x')
      element.style.removeProperty('--enso-look-y')
    }
    if (!allowMotion) { reset(); return }
    const paint = () => {
      frame = 0
      if (!point || document.hidden) return
      const bounds = element.getBoundingClientRect()
      if (bounds.width === 0 || bounds.height === 0) return
      const look = ensoGaze(point.x, point.y, bounds.x + bounds.width / 2, bounds.y + bounds.height / 2)
      element.style.setProperty('--enso-look-x', look.x.toFixed(2) + 'px')
      element.style.setProperty('--enso-look-y', look.y.toFixed(2) + 'px')
      if (resetTimer !== undefined) clearTimeout(resetTimer)
      resetTimer = setTimeout(reset, 1800)
    }
    const lookAt = (x: number, y: number) => {
      point = { x, y }
      if (!frame) frame = requestAnimationFrame(paint)
    }
    const onMove = (e: PointerEvent) => { if (e.pointerType !== 'touch') lookAt(e.clientX, e.clientY) }
    const onDown = (e: PointerEvent) => {
      if (e.target instanceof Element && e.target.closest('button, input, select, textarea, summary, a[href]')) lookAt(e.clientX, e.clientY)
    }
    const onFocus = (e: FocusEvent) => {
      if (!(e.target instanceof Element) || !e.target.matches('button, input, select, textarea, summary, a[href]')) return
      const b = e.target.getBoundingClientRect()
      lookAt(b.x + b.width / 2, b.y + b.height / 2)
    }
    document.addEventListener('pointermove', onMove, { passive: true })
    document.addEventListener('pointerdown', onDown, { passive: true })
    document.addEventListener('focusin', onFocus)
    document.addEventListener('pointerleave', reset)
    window.addEventListener('blur', reset)
    return () => {
      document.removeEventListener('pointermove', onMove)
      document.removeEventListener('pointerdown', onDown)
      document.removeEventListener('focusin', onFocus)
      document.removeEventListener('pointerleave', reset)
      window.removeEventListener('blur', reset)
      reset()
    }
  }, [allowMotion, sceneKey])

  useEffect(() => {
    // Only live events react. A signal received while paused/hidden never plays later.
    const freshGesture = lastSignal.current.gesture !== gesture.epoch
    const freshCup = lastSignal.current.savedCup !== savedCupSequence
    const changedScene = lastSignal.current.sceneKey !== sceneKey
    lastSignal.current = { gesture: gesture.epoch, savedCup: savedCupSequence, sceneKey }
    if (changedScene) { playing.current?.cancel(); playing.current = null }
    if (!allowMotion) {
      playing.current?.cancel()
      playing.current = null
      return
    }
    const layer = reactionRef.current
    if (!layer?.animate || (!freshCup && !freshGesture)) return
    // A real successful save owns the response. Do not queue a tap behind it.
    if (!freshCup && playing.current?.id === 'enso-cup-saved' && playing.current.playState === 'running') return
    playing.current?.cancel()
    const playful = gesture.kind === 'playful'
    const animation = layer.animate(freshCup ? [
      { transform: 'none', offset: 0 },
      { transform: 'translateY(-3px) scale(1.08,.94) rotate(-8deg)', offset: .28 },
      { transform: 'scale(.98,1.04) rotate(3deg)', offset: .56 },
      { transform: 'none', offset: 1 },
    ] : [
      { transform: 'none', offset: 0 },
      { transform: 'scale(1.12, .86) rotate(4deg)', offset: .12 },
      { transform: `translateY(-2px) scale(.94, 1.09) rotate(${playful ? -14 : -7}deg)`, offset: .31 },
      { transform: 'scale(1.02, .97)', offset: .57 },
      { transform: 'none', offset: 1 },
    ], { duration: freshCup ? 1250 : playful ? 1600 : 1150, easing: 'cubic-bezier(.22,.61,.36,1)' })
    animation.id = freshCup ? 'enso-cup-saved' : 'enso-tap'
    playing.current = animation
  }, [gesture, savedCupSequence, allowMotion, sceneKey])

  useEffect(() => () => { playing.current?.cancel(); playing.current = null }, [])

  const inkId = useId()
  return (
    <span ref={rootRef} className="enso-actor" aria-hidden="true" data-enso-actor=""
      data-motion={allowMotion ? 'on' : 'off'} data-gesture={gesture.kind}
      data-open={open} data-busy={busy}>
      <span ref={reactionRef} className="enso-reaction">
        <svg className="enso-breath" viewBox="0 0 40 40" focusable="false" aria-hidden="true">
          {/* An open, tapering brush contour rather than a closed loading spinner. */}
          <defs><linearGradient id={inkId} x1="10%" y1="10%" x2="95%" y2="90%">
            <stop stopColor="#33443e"/><stop offset=".48" stopColor="#58684d"/>
            <stop offset=".75" stopColor="#a59e64"/><stop offset="1" stopColor="#48553d"/>
          </linearGradient></defs>
          <path fill={'url(#'+inkId+')'} d="M32.81,13.56 L33.63,15.05 L34.26,16.65 L34.70,18.33 L34.94,20.06 L34.96,21.83 L34.76,23.60 L34.35,25.35 L33.72,27.05 L32.87,28.68 L31.83,30.20 L30.59,31.60 L29.19,32.85 L27.63,33.92 L25.94,34.80 L24.14,35.48 L22.27,35.93 L20.34,36.16 L18.39,36.15 L16.45,35.90 L14.55,35.42 L12.73,34.70 L11.00,33.77 L9.39,32.64 L7.94,31.31 L6.66,29.82 L5.58,28.19 L4.71,26.43 L4.07,24.59 L3.66,22.69 L3.49,20.75 L3.56,18.81 L3.87,16.90 L4.41,15.05 L5.17,13.28 L6.15,11.63 L7.31,10.12 L8.65,8.76 L10.14,7.58 L11.75,6.59 L13.46,5.81 L15.24,5.25 L17.06,4.90 L18.91,4.78 L20.74,4.87 L22.53,5.18 L24.26,5.70 L25.90,6.41 L27.43,7.30 Q27.84,8.84 26.30,9.25 L24.92,8.70 L23.49,8.32 L22.03,8.11 L20.58,8.08 L19.15,8.21 L17.76,8.50 L16.42,8.95 L15.16,9.54 L13.98,10.27 L12.91,11.12 L11.95,12.07 L11.12,13.12 L10.42,14.24 L9.86,15.43 L9.45,16.67 L9.18,17.93 L9.06,19.21 L9.08,20.49 L9.26,21.75 L9.57,22.99 L10.02,24.17 L10.61,25.30 L11.32,26.36 L12.14,27.33 L13.07,28.20 L14.10,28.97 L15.21,29.62 L16.39,30.15 L17.63,30.55 L18.92,30.80 L20.23,30.92 L21.56,30.89 L22.88,30.70 L24.18,30.37 L25.45,29.89 L26.66,29.27 L27.80,28.51 L28.86,27.61 L29.81,26.59 L30.64,25.45 L31.34,24.22 L31.89,22.89 L32.29,21.50 L32.52,20.05 L32.58,18.58 L32.45,17.08 L32.14,15.60 L31.65,14.15 Q31.94,13.27 32.81,13.56 Z" />
          <g className="enso-gaze" fill="currentColor">
            <ellipse className="enso-eye" cx="17" cy="19.5" rx="1.7" ry="2.25" />
            <ellipse className="enso-eye" cx="23" cy="19.5" rx="1.7" ry="2.25" />
          </g>
        </svg>
      </span>
    </span>
  )
}
