import { readCva } from './cva'
import { hasRoomSession } from './roomClient'

const validRoomId = (id:string) => /^[a-f0-9]{32}$/.test(id)
const endedPrefix = 'bm-room-ended:'

// Host-account login is independent of the stored per-room token and there
// is no persisted account binding for host draft ownership. Do not list or
// newly expose those drafts until that identity contract exists.
function hasLocalGuestSession(id:string):boolean {
  try { return validRoomId(id) && hasRoomSession(id) && JSON.parse(localStorage.getItem('bm-room-session:'+id) ?? 'null')?.kind === 'guest' }
  catch { return false }
}

export function isExpiredRoom(id:string):boolean {
  try { return hasLocalGuestSession(id) && localStorage.getItem(endedPrefix+id) === 'expired' }
  catch { return false }
}

/** A previously acknowledged partial reveal is local terminal evidence only. */
export function isUnsubmittedRoom(id:string):boolean {
  try { return hasLocalGuestSession(id) && localStorage.getItem(endedPrefix+id) === 'unsubmitted' }
  catch { return false }
}

/** No server data or credentials in the export. Preserve the exact existing
 * local bytes, not a reconstruction or a newly associated guest draft. */
export function readSavedRoomDraft(id:string,lots?:readonly string[]) {
  try {
    if (!hasLocalGuestSession(id)) return undefined
    const raw = localStorage.getItem('bm-room-draft:'+id)
    if (raw === null) return undefined
    const cards = readCva(raw)
    if (!cards.length || cards.some((card,i)=>card.id !== String(i+1) || (lots && card.name !== lots[i])) ||
        (lots && lots.length !== cards.length)) return undefined
    return {raw,names:cards.map(card=>card.name)}
  } catch { return undefined }
}

/** Never expose an active or unrelated guest draft in the closed-room list. */
export function collectClosedRoomDrafts() {
  const drafts:{id:string;names:string[];reason:'expired'|'unsubmitted'}[] = []
  try {
    for (let i=0;i<localStorage.length;i++) {
      const key = localStorage.key(i)
      if (!key?.startsWith(endedPrefix)) continue
      const id = key.slice(endedPrefix.length)
      const reason = localStorage.getItem(key)
      if (reason !== 'expired' && reason !== 'unsubmitted') continue
      const draft = readSavedRoomDraft(id)
      if (draft) drafts.push({id,names:draft.names,reason})
    }
  } catch { /* Leave unavailable raw bytes untouched. */ }
  return drafts.sort((a,b)=>a.id.localeCompare(b.id))
}
