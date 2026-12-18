import { affectiveScore, blankCva, CVA_DEFECTS, validScale, type CvaRecord } from '../src/cupping/cva.js'

export type RoomAffectiveCard = Pick<CvaRecord, 'quality'|'uneven'|'defective'|'defect'|'reviewed'>

function arrayOf<T>(value: unknown, length: number, element: (entry: unknown) => entry is T): value is T[] {
  return Array.isArray(value) && value.length === length && value.every(element)
}

export function parseRoomAffectiveCards(value: unknown, lotCount: number): RoomAffectiveCard[] | null {
  if (!Array.isArray(value) || value.length !== lotCount) return null
  const cards: RoomAffectiveCard[] = []
  const bool = (entry: unknown): entry is boolean => typeof entry === 'boolean'
  for (const cell of value) {
    if (!cell || typeof cell !== 'object' ||
        !arrayOf(cell.quality, 8, (entry): entry is number => validScale(entry, 1, 9)) ||
        !arrayOf(cell.uneven, 5, bool) || !arrayOf(cell.defective, 5, bool) || cell.reviewed !== true ||
        typeof cell.defect !== 'string' || (cell.defect !== '' && !Object.hasOwn(CVA_DEFECTS, cell.defect))) return null
    const card: RoomAffectiveCard = {
      quality:cell.quality, uneven:cell.uneven, defective:cell.defective, defect:cell.defect, reviewed:true,
    }
    if (affectiveScore({...blankCva(), ...card}) === null) return null
    cards.push(card)
  }
  return cards
}

export function roomScoreSummary(lots: readonly string[], entries: readonly RoomAffectiveCard[][]) {
  return lots.map((name, index) => {
    const scores = entries.map(cards => affectiveScore({...blankCva(), ...cards[index]}))
      .filter((score): score is number => score !== null)
    const count = scores.length
    const mean = count ? scores.reduce((sum, score) => sum + score, 0) / count : null
    const spread = count > 1 ? Math.max(...scores) - Math.min(...scores) : null
    return {name,count,mean,spread}
  })
}

export function participantScoreSummary(number: number, cards: readonly RoomAffectiveCard[]) {
  const values = cards.map(card => affectiveScore({...blankCva(), ...card})).filter((score): score is number => score !== null)
  return {number,count:values.length,mean:values.length ? values.reduce((a,b) => a+b,0)/values.length : null}
}
