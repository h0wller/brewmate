// The explicit experimental build is local-only for journal synchronization.
// Do not use a query parameter or mutable storage flag for this boundary.
export const isExperimentalLocalOnly = (): boolean => import.meta.env.MODE === 'experiment'
export const EXPERIMENT_SYNC_DISABLED = 'Облачная синхронизация отключена в экспериментальном режиме.'
