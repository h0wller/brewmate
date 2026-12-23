import { expect, it, vi } from 'vitest'
import { hasRoomActivity, setRoomActivity, subscribeRoomActivity } from './roomActivity'

it('holds the reload gate until every room or pending write has finished', () => {
  const a = {}, b = {}
  const changed = vi.fn()
  const unsubscribe = subscribeRoomActivity(changed)
  try {
    expect(hasRoomActivity()).toBe(false)
    setRoomActivity(a,true)
    setRoomActivity(b,true)
    setRoomActivity(a,false)
    expect(hasRoomActivity()).toBe(true)
    setRoomActivity(b,false)
    expect(hasRoomActivity()).toBe(false)
    expect(changed).toHaveBeenCalledTimes(2)
  } finally {setRoomActivity(a,false);setRoomActivity(b,false);unsubscribe()}
})
