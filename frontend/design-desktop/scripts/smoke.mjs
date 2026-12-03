import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { fileURLToPath } from 'node:url'
import { createRequire } from 'node:module'
import path from 'node:path'
import { assertCurrentDesktopBuild } from './build-inputs.mjs'
import { createTestScratch, detachedTestProcess, stopTestTree } from '../../../scripts/lib/test-scratch.mjs'

const require = createRequire(import.meta.url)
const electron = require('electron')
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
await assertCurrentDesktopBuild(root)
const scratch = await createTestScratch('desktop-smoke-')
// Prepared for an explicitly authorized CPU-only host; do not run in the cloud GPU-ban cohort.
// Requires a working OS display and Chromium's normal sandbox.
// Never add --no-sandbox or --disable-setuid-sandbox to make a container pass.
let child
let found = false
let output = ''
let timedOut = false
let timer
try {
  child = spawn(electron, [root, '--desktop-smoke', '--core-cpu-only'], {
    stdio: ['ignore', 'pipe', 'pipe'],
    shell: false,
    detached: detachedTestProcess,
    env: scratch.environment({ ...process.env, ELECTRON_ENABLE_SECURITY_WARNINGS: 'true' }),
  })
  timer = setTimeout(() => {
    timedOut = true
    void stopTestTree(child, 'SIGTERM', 2_000)
  }, 60_000)
  child.stdout.on('data', (chunk) => {
    process.stdout.write(chunk)
    output = (output + chunk.toString()).slice(-128 * 1024)
    found ||= output.includes('DESKTOP_SMOKE ')
  })
  child.stderr.on('data', (chunk) => process.stderr.write(chunk))
  const [code, signal] = await once(child, 'exit')
  if (timedOut || code !== 0 || !found) {
    console.error(
      `Desktop runtime smoke failed: code=${code}, signal=${signal}, report=${found}, timedOut=${timedOut}`,
    )
    process.exitCode = 1
  }
} catch (error) {
  console.error(error.message)
  process.exitCode = 1
} finally {
  clearTimeout(timer)
  await stopTestTree(child).catch(() => {})
  await scratch.remove()
}
