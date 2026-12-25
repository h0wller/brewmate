export type SettingsOperationKind = 'import' | 'export' | 'sync' | 'connection' | 'import-recipes' | 'export-recipes'
type Group = 'backup' | 'sync' | 'recipes'
type Operation = { id: number; kind: SettingsOperationKind; group: Group; message: string }
type State = {
  active: Operation | null
  result: (Operation & { acknowledged: boolean }) | null
  messages: Record<Group, string>
  memoryCopyAvailable: boolean
  protectResultForReload: boolean
}

const groups: Record<SettingsOperationKind, Group> = {
  import: 'backup', export: 'backup', sync: 'sync', connection: 'sync',
  'import-recipes': 'recipes', 'export-recipes': 'recipes',
}

// Same-document activity only. No operation payload, connection credential,
// persistence, cancellation or automatic replay is stored here.
export function createSettingsOperationOwner() {
  let state: State = {
    active: null, result: null,
    messages: { backup: '', sync: '', recipes: '' }, memoryCopyAvailable: false, protectResultForReload: false,
  }
  let sequence = 0
  let reloadRequested = false
  const listeners = new Set<() => void>()
  const publish = (next: State) => {
    state = next
    for (const listener of [...listeners]) listener()
  }
  const isBusy = () => state.active !== null
  const needsAcknowledgment = () => state.protectResultForReload && Boolean(state.result && !state.result.acknowledged)
  return {
    getSnapshot: () => state,
    subscribe(listener: () => void) {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    isBusy,
    blocksReload: () => isBusy() || needsAcknowledgment(),
    // Remember a reload request even if another activity (e.g. a bean draft)
    // is the only blocker at this moment. Later Settings operations can
    // overlap that deferred request; ordinary earlier results do not.
    onReloadRequested() {
      reloadRequested = true
      if (isBusy() && !state.protectResultForReload) publish({ ...state, protectResultForReload: true })
    },
    onReloadCommitted() {
      reloadRequested = false
      if (state.protectResultForReload) publish({ ...state, protectResultForReload: false })
    },
    // Local consent cancellation or a refused precondition, not a new async action.
    note(group: Group, message: string) {
      if (!isBusy()) publish({
        ...state,
        result: state.result?.group === group ? { ...state.result, message } : state.result,
        messages: { ...state.messages, [group]: message },
      })
    },
    acknowledge(id: number) {
      if (!state.active && state.result?.id === id && !state.result.acknowledged)
        publish({ ...state, result: { ...state.result, acknowledged: true }, protectResultForReload: false })
    },
    begin(kind: SettingsOperationKind, pending: string, preserveGroupMessage = false) {
      if (isBusy()) return null
      const id = ++sequence
      const group = groups[kind]
      const operation = { id, kind, group, message: pending }
      publish({
        ...state, active: operation, result: null,
        protectResultForReload: reloadRequested || state.protectResultForReload,
        messages: { ...state.messages, [group]: preserveGroupMessage ? state.messages[group] : pending },
      })
      const owns = () => state.active?.id === id
      return {
        id,
        message(message: string) {
          if (!owns()) return
          publish({
            ...state, active: { ...operation, message },
            messages: { ...state.messages, [group]: message },
          })
        },
        allowMemoryCopy() {
          if (owns() && !state.memoryCopyAvailable) publish({ ...state, memoryCopyAvailable: true })
        },
        finish() {
          if (!owns() || !state.active) return
          publish({ ...state, active: null, result: { ...state.active, acknowledged: false } })
        },
      }
    },
  }
}

export type SettingsOperationOwner = ReturnType<typeof createSettingsOperationOwner>
