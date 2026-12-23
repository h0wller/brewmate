import { fileURLToPath } from 'node:url'
import { defineConfig } from 'vite'

const root = fileURLToPath(new URL('.', import.meta.url))
const repoRoot = fileURLToPath(new URL('../..', import.meta.url))

export default defineConfig({
  root,
  server: {
    host: '127.0.0.1',
    port: Number(process.env.BM_QR_PORT ?? 4197),
    strictPort: true,
    fs: { allow: [repoRoot] },
  },
})
