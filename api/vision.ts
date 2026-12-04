/* Бесплатный AI для обычных пользователей: фото пачки → JSON с зерном и рецептом.
   Ключи провайдеров лежат только в переменных окружения сервера. Клиент не присылает свой текст запроса
   (только метод заваривания и картинку), а число запросов ограничено на человека и на всех в день,
   чтобы бесплатные квоты не сгорели за вечер.
   В production предупреждаем о per-instance fallback, не раскрывая значения переменных окружения. */
import {
  createSharedCounterFallbackWarning, handle, memoryStore, newHealth, resolveSharedVisionStoreConfig,
  upstashProviderStateStore, upstashStore,
} from '../server/vision.js'
import type { CounterStore, Deps } from '../server/vision.js'

const env = process.env
const sharedStore = resolveSharedVisionStoreConfig(env)
const { url, token } = sharedStore
const store: CounterStore = sharedStore.enabled ? upstashStore(url!, token!, fetch) : memoryStore()
const health = newHealth()
const providerState = sharedStore.enabled ? upstashProviderStateStore(url!, token!, fetch) : undefined
const warnCounterFallback = createSharedCounterFallbackWarning(
  message => console.warn(`[BrewMate AI] ${message}`),
)

if (sharedStore.warning) console.warn(`[BrewMate AI] ${sharedStore.warning}`)

export default {
  fetch(request: Request) {
    const deps: Deps = {
      env, fetch, store, health, providerState, now: Date.now,
      log: m => console.error(m),
      onCounterFallback: sharedStore.enabled ? warnCounterFallback : undefined,
    }
    return handle(request, deps)
  },
}
