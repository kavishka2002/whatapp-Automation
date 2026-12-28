import { defineConfig, externalizeDepsPlugin } from 'electron-vite'
import react from '@vitejs/plugin-react'
import path from 'node:path'

export default defineConfig({
  main: { plugins: [externalizeDepsPlugin()], build: { rollupOptions: { input: { index: path.resolve(__dirname, 'src/main/index.ts') } } } },
  preload: { plugins: [externalizeDepsPlugin()], build: { rollupOptions: { input: { index: path.resolve(__dirname, 'src/preload/index.ts') } } } },
  renderer: { root: '.', plugins: [react()], resolve: { alias: { '@': path.resolve(__dirname, 'src/renderer') } }, server: { watch: { ignored: ['**/release/**', '**/out/**', '**/.wwebjs_cache/**', '**/resources/browser/**'] } }, build: { rollupOptions: { input: path.resolve(__dirname, 'index.html') } } }
})
