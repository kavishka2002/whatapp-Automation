import { spawn } from 'node:child_process'
import { fileURLToPath } from 'node:url'

// Some Node/Electron tooling leaves this variable set in the parent shell.
// Electron then starts in Node mode and does not expose app, BrowserWindow, etc.
delete process.env.ELECTRON_RUN_AS_NODE

const electronViteCli = fileURLToPath(new URL('../node_modules/electron-vite/bin/electron-vite.js', import.meta.url))
const child = spawn(process.execPath, [electronViteCli, ...process.argv.slice(2)], {
  stdio: 'inherit',
  env: process.env,
})

child.on('error', (error) => {
  console.error('Could not start Electron Vite:', error.message)
  process.exitCode = 1
})
child.on('exit', (code) => {
  process.exitCode = code ?? 1
})
