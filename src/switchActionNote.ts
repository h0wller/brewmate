// Guided title already gives the manual valve action. Strip only a matching
// leading, complete duplicate, never a custom direction or other recipe text.
export function switchActionNote(note: string | undefined, valve: 'open' | 'closed') {
  const action = valve === 'open' ? 'открой' : 'закрой'
  const prefix = new RegExp(`^(?:${action} клапан(?: вручную)?|клапан:\\s*${action} вручную)(?:[.!?]\\s*|\\s+и\\s+|$)`, 'i')
  const text = note?.trim() ?? ''
  const rest = text.replace(prefix, '').trim()
  return rest === text ? text : rest.charAt(0).toUpperCase() + rest.slice(1)
}
