import { affectiveScore, blankCva, readCva } from '../../src/cupping/cva.ts'

export const MAX_NOTES_LENGTH = 500
export const blankRoomCard = lot => ({ ...blankCva(), id: lot, name: lot })

/** Bind validated affective inputs to the room's canonical lot identities.
 * Descriptive sections, posted calculated scores, and extra fields are never trusted.
 */
export function readRoomCards(input, lots) {
  if (!Array.isArray(input) || input.length !== lots.length) throw new Error('В карточке должны быть все образцы комнаты.')
  const projected = input.map((card, index) => {
    const lot = lots[index]
    if (card?.id !== lot || typeof card.affectiveNotes !== 'string' || card.affectiveNotes.length > MAX_NOTES_LENGTH) {
      throw new Error('Проверьте образцы и длину заметок.')
    }
    const { quality, uneven, defective, defect, reviewed, affectiveNotes } = card
    return { ...blankRoomCard(lot), quality, uneven, defective, defect, reviewed, affectiveNotes }
  })
  return readCva(JSON.stringify(projected))
}

export function completeRoomCards(input, lots) {
  const cards = readRoomCards(input, lots)
  if (cards.some(card => affectiveScore(card) === null)) throw new Error('Завершите форму SCA-104 для каждого образца.')
  return cards
}
