import type { Grind, GrinderProfile } from '../types'
import type { GrindSize } from './size'
import { SIZE_LABEL } from './size'
import { findGrinder } from './catalog'
import { sameGrinderProfile } from './grind'
import { APPROX } from './profile'

export type GrinderMatch = 'same' | 'different' | 'unconfirmed' | 'none'

/* A saved plan may predate profile IDs. Match by model only while neither side
   carries a profile ID; renamed/other profiles stay unconfirmed. */
export function matchRecipeGrinder(saved: Grind['grinder'], current: Grind['grinder']): GrinderMatch {
  if (!saved || !current) return 'none'
  if (saved.id !== current.id) return 'different'
  if (saved.id === 'custom' || current.id === 'custom') return 'unconfirmed'
  if (sameGrinderProfile(saved, current)) return 'same'
  if (saved.profileId || current.profileId) return 'unconfirmed'
  const model = findGrinder(saved.id)
  const name = (g: NonNullable<Grind['grinder']>) => (g.label?.trim() || model?.label || g.id).toLowerCase()
  return name(saved) === name(current) ? 'same' : 'unconfirmed'
}

export interface RecipeGrindView {
  hasGrind: boolean
  saved?: string
  savedApprox?: string
  size?: GrindSize
  sizeLabel?: string
  grinderLabel?: string
  match: GrinderMatch
  missing: boolean
  offer?: string
  profileApprox?: string
  grinderMismatch: boolean
}

/* Source priority: user's saved plan setting first; personal calibration only
   for the same profile and size; approximate values are references, not settings. */
export function recipeGrindView(
  grind: Grind | undefined,
  profile: GrinderProfile,
  effectiveGrinder?: Grind['grinder'],
): RecipeGrindView {
  const raw = grind?.setting?.trim()
  const savedApprox = raw?.startsWith(APPROX) ? raw : undefined
  const saved = raw && !savedApprox ? raw : undefined
  const size = grind?.size
  const grinder = grind?.grinder ?? effectiveGrinder
  const match = effectiveGrinder && !grind?.grinder && profile.grinder
    ? 'same'
    : matchRecipeGrinder(grind?.grinder, profile.grinder)
  const calibration = size && match === 'same' ? profile.calibration[size]?.trim() : undefined
  const offer = !saved && calibration && !calibration.startsWith(APPROX) ? calibration : undefined
  const profileApprox = !saved && calibration?.startsWith(APPROX) ? calibration : undefined
  const hasGrind = !!(raw || size || grind?.grinder)
  return {
    hasGrind,
    saved, savedApprox, size,
    sizeLabel: size ? SIZE_LABEL[size] : undefined,
    grinderLabel: grinder ? (findGrinder(grinder.id)?.label ?? grinder.label ?? grinder.id) : undefined,
    match,
    missing: !saved,
    offer, profileApprox,
    grinderMismatch: hasGrind && match !== 'same',
  }
}
