import {defineConfig} from 'vitest/config'
export default defineConfig({test:{include:['experiments/enso-advice-quality/runner.test.ts'],environment:'node'}})
