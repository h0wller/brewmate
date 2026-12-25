import { useEffect, useRef, useState } from 'react'
import { reportStorageError } from './storageError'

interface SectionSnapshot<T> { value: T; raw: string | null | undefined; failure?: unknown }

const conflict = () => new Error('Данные изменились в другой вкладке. Сохранение остановлено; исходные записи не перезаписаны.')

/* The projection and its witness must belong to the same storage observation.
   This is a conservative byte check, not an atomic localStorage transaction. */
export function readConfirmedSection<T>(key: string, load: () => T, assertWritable: () => void): SectionSnapshot<T> {
  let value: T
  try {
    const raw = localStorage.getItem(key)
    value = load()
    assertWritable()
    if (localStorage.getItem(key) !== raw) throw conflict()
    return { value, raw }
  } catch (failure) {
    return { value: load(), raw: undefined, failure }
  }
}

/* No persistence on mount, hydration or publication of a merged snapshot.
   Explicit user actions compare the witness, persist, confirm and only then
   publish the projection. Callers must not indicate success on false. */
export function useConfirmedSection<T>(key: string, load: () => T, assertWritable: () => void,
  save: (value: T) => boolean, serialize: (value: T) => string = JSON.stringify) {
  const [snapshot, setSnapshot] = useState(() => readConfirmedSection(key, load, assertWritable))
  const confirmed = useRef(snapshot)
  useEffect(() => {
    if (confirmed.current.failure) reportStorageError(key, confirmed.current.failure)
  }, [key])
  const publish = (next: SectionSnapshot<T>) => {
    confirmed.current = next
    setSnapshot(next)
  }
  const adopt = (value: T): boolean => {
    try {
      const raw = serialize(value)
      if (localStorage.getItem(key) !== raw) throw conflict()
      publish({ value, raw })
      return true
    } catch (error) {
      // Do not bless another tab's bytes or permit a subsequent stale write.
      confirmed.current = { ...confirmed.current, raw: undefined, failure: error }
      reportStorageError(key, error)
      return false
    }
  }
  const change = (next: (value: T) => T): boolean => {
    try {
      const before = confirmed.current
      assertWritable()
      if (before.raw === undefined || localStorage.getItem(key) !== before.raw) throw conflict()
      const value = next(before.value)
      if (!save(value)) return false
      return adopt(value)
    } catch (error) {
      reportStorageError(key, error)
      return false
    }
  }
  return { value: snapshot.value, raw: snapshot.raw, change, adopt }
}
