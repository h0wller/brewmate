import { CVA_SECTIONS, validScale } from '../src/cupping/cva.js'
import { CVA_DESCRIPTOR_GROUPS } from '../src/cupping/cvaDescriptors.js'

export type DescriptiveBallot = { intensity: number[]; tags: string[][]; tagGroupsReviewed: boolean[] }

function parseTags(value: unknown): string[][] | null {
  if (!Array.isArray(value) || value.length !== CVA_DESCRIPTOR_GROUPS.length) return null
  const result: string[][] = []
  for (const [index, group] of CVA_DESCRIPTOR_GROUPS.entries()) {
    const values: unknown = value[index]
    const allowed = group.options.map(entry => entry[0])
    if (!Array.isArray(values) || values.length > group.max ||
        !values.every((tag: unknown): tag is string => typeof tag === 'string' && allowed.some(label => label === tag)) ||
        new Set(values).size !== values.length) return null
    result.push(allowed.filter(tag => values.includes(tag)))
  }
  return result
}

/** Ordered per-lot ballot. Free text is not part of this shared result. */
export function parseDescriptiveBallots(input: unknown, lotCount: number): DescriptiveBallot[] | null {
  if (!Array.isArray(input) || input.length !== lotCount) return null
  const parsed: DescriptiveBallot[] = []
  for (const lot of input) {
    if (!lot || typeof lot !== 'object' ||
        !Array.isArray(lot.intensity) || lot.intensity.length !== CVA_SECTIONS.length ||
        !lot.intensity.every((value: unknown) => validScale(value,0,15))) return null
    const tags = parseTags(lot.tags)
    const reviewed = lot.tagGroupsReviewed
    if (!tags || !Array.isArray(reviewed) || reviewed.length !== tags.length ||
        !reviewed.every((value:unknown) => typeof value === 'boolean') ||
        tags.some((values,index) => values.length > 0 && !reviewed[index])) return null
    parsed.push({intensity:[...lot.intensity],tags,tagGroupsReviewed:[...reviewed]})
  }
  return parsed
}

/** No total quality score: display intensity by section and actual tag counts. */
export function descriptiveRoomSummary(lots: readonly string[], entries: readonly DescriptiveBallot[][]) {
  return lots.map((name,index) => {
    const ballots = entries.map(entry => entry[index]).filter((entry): entry is DescriptiveBallot => Boolean(entry))
    return {
      name,count:ballots.length,
      intensity:CVA_SECTIONS.map((section,i) => {
        const values = ballots.map(ballot => ballot.intensity[i]).filter(value => validScale(value,0,15))
        return {
          section,count:values.length,mean:values.length ? values.reduce((a,b) => a+b,0)/values.length : null,
          range:values.length > 1 ? {min:Math.min(...values),max:Math.max(...values)} : null,
        }
      }),
      tags:CVA_DESCRIPTOR_GROUPS.map(({title,options},i) => ({
        title,denominator:ballots.filter(ballot => ballot.tagGroupsReviewed[i]).length,
        frequencies:options.map(([label]) => ({label,count:ballots.filter(ballot => ballot.tags[i]?.includes(label)).length}))
          .filter(v => v.count > 0),
      })),
    }
  })
}
