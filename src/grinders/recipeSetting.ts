import type { Grind, GrinderProfile } from '../types'
import type { GrindSize } from './size'
import { SIZE_LABEL } from './size'
import { findGrinder } from './catalog'
import { sameGrinderProfile } from './grind'
import { isApproximateSetting } from '../grind/setting'

export type GrinderMatch = 'same' | 'different' | 'unconfirmed' | 'none'

/* A saved plan without a matching profile anchor cannot be confirmed as the
   same physical grinder, even when model and name match. */
export function matchRecipeGrinder(saved: Grind['grinder'], current: Grind['grinder']): GrinderMatch {
  if (!saved || !current) return 'none'
  if (saved.id !== current.id) return 'different'
  if (saved.id === 'custom' || current.id === 'custom') return 'unconfirmed'
  return sameGrinderProfile(saved, current) ? 'same' : 'unconfirmed'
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
  const savedApprox = isApproximateSetting(raw) ? raw : undefined
  const saved = raw && !savedApprox ? raw : undefined
  const size = grind?.size
  const grinder = grind?.grinder ?? effectiveGrinder
  const match = effectiveGrinder && !grind?.grinder && profile.grinder
    ? 'same'
    : matchRecipeGrinder(grind?.grinder, profile.grinder)
  const calibration = size && match === 'same' ? profile.calibration[size]?.trim() : undefined
  const offer = !saved && calibration && !isApproximateSetting(calibration) ? calibration : undefined
  const profileApprox = !saved && isApproximateSetting(calibration) ? calibration : undefined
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
