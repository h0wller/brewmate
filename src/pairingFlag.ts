/* Явная конфигурация сборки: без VITE_BM_PAIRING=1 QR-обмен не показывается
   и не делает сетевых запросов. Значение читается при вызове, не при импорте. */
export const pairingEnabled = (): boolean => import.meta.env.VITE_BM_PAIRING === '1'
