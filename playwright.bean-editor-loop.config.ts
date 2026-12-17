import { defineConfig } from '@playwright/test'

const port = process.env.BEAN_LOOP_PRODUCTION ? 4183 : 4182
const baseURL = `http://127.0.0.1:${port}`

export default defineConfig({
  testDir: './qa',
  testMatch: '**/bean-editor-loop.pw.ts',
  forbidOnly: true,
  reporter: 'list',
  use: {
    baseURL,
    browserName: 'chromium',
    launchOptions: { executablePath: process.env.BMUX_CHROMIUM_PATH },
  },
  webServer: {
    command: `npm run ${process.env.BEAN_LOOP_PRODUCTION ? 'preview' : 'dev'} -- --host 127.0.0.1 --port ${port} --strictPort`,
    url: baseURL,
    reuseExistingServer: false,
  },
})
