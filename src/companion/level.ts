/* Уровень знаний пользователя — влияет на подсказки помощника. */
import { reportStorageError } from '../storageError'
export type SkillLevel = 'beginner' | 'enthusiast' | 'pro'

const KEY = 'brewmate.skillLevel.v1'
export const SKILL_LEVEL_CHANGED = 'brewmate:skill-level-changed'

export const loadSkillLevel = (): SkillLevel => {
  try {
    const v = localStorage.getItem(KEY)
    if (v === 'beginner' || v === 'enthusiast' || v === 'pro') return v
  } catch { /* ignore */ }
  return 'enthusiast'
}

export const saveSkillLevel = (l: SkillLevel): boolean => {
  try {
    localStorage.setItem(KEY, l)
    if (typeof window !== 'undefined') window.dispatchEvent(new Event(SKILL_LEVEL_CHANGED))
    return true
  } catch (e) {
    reportStorageError(KEY, e)
    return false
  }
}

export const LEVEL_LABEL: Record<SkillLevel, string> = {
  beginner: 'Новичок',
  enthusiast: 'Любитель',
  pro: 'Профессионал',
}

/* Новичкам показываем меньше полей и больше подсказок. */
export const showAdvanced = (l: SkillLevel) => l !== 'beginner'
export const showHints = (l: SkillLevel) => l !== 'pro'