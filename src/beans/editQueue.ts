import type { BeanProfile } from '../types'
import type { BeanMutationResult } from '../storage'
import { createRecordEditQueue } from '../recordEditQueue'
import type { RecordEditState } from '../recordEditQueue'

export interface BeanEditState {
  beans: BeanProfile[]
  pending: number
  saving: boolean
  error: string | null
}

const toBeanState = ({ records, ...state }: RecordEditState<BeanProfile>): BeanEditState => ({
  ...state, beans: records,
})

/** Compatibility adapter for the existing Bean UI and callers. */
export function createBeanEditQueue(
  initial: BeanProfile[],
  deps: {
    withLock: <T>(operation: () => T) => Promise<T>
    commit: (expected: BeanProfile, desired: BeanProfile) => BeanMutationResult
    onState: (state: BeanEditState) => void
  },
) {
  const queue = createRecordEditQueue(initial, {
    withLock: deps.withLock,
    label: 'зерно',
    commit: (expected, desired) => {
      const result = deps.commit(expected, desired)
      return 'error' in result ? result : { records: result.beans }
    },
    onState: state => deps.onState(toBeanState(state)),
  })
  return { ...queue, state: () => toBeanState(queue.state()) }
}
