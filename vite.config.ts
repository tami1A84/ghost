import { defineConfig } from 'vite'

export default defineConfig({
  build: { target: 'safari18', sourcemap: true },
  server: { host: 'localhost' },
})
