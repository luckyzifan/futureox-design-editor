// Chromium GPU capability probe for this machine. Spawns the desktop host with
// `--desktop-gpu-probe`, forwards the bounded report and exits. It never builds
// or writes anything: a stale or missing renderer bundle cannot change what the
// GPU process reports.
//
//   node scripts/gpu-probe.mjs                      # report only, always exit 0
//   node scripts/gpu-probe.mjs --require-accelerated # exit 3 unless gpu_compositing is accelerated
//   node scripts/gpu-probe.mjs --core-cpu-only       # report the strict CPU launch
//
// Extra arguments are passed through unchanged, so the probe describes the same
// switches a real launch would use.
import { spawn } from 'node:child_process'
import { createRequire } from 'node:module'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { GPU_PROBE_FLAG, GPU_PROBE_SUMMARY_PREFIX } from '../src/gpu-probe.mjs'

const require = createRequire(import.meta.url)
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const electron = require('electron')
const passthrough = process.argv.slice(2).filter(value => value !== '--require-accelerated')
const requireAccelerated = process.argv.includes('--require-accelerated')
const child = spawn(electron, [root, GPU_PROBE_FLAG, ...passthrough], {
  stdio: ['ignore', 'pipe', 'pipe'],
  shell: false,
  env: { ...process.env, ELECTRON_ENABLE_SECURITY_WARNINGS: 'true' },
})
let output = ''
let timedOut = false
const timer = setTimeout(() => {
  timedOut = true
  child.kill('SIGTERM')
  setTimeout(() => child.kill('SIGKILL'), 2_000).unref()
}, 45_000)
child.stdout.on('data', (chunk) => {
  process.stdout.write(chunk)
  output = (output + chunk.toString()).slice(-64 * 1024)
})
child.stderr.on('data', (chunk) => process.stderr.write(chunk))
child.on('error', (error) => {
  clearTimeout(timer)
  console.error(error.message)
  process.exitCode = 1
})
child.on('exit', (code, signal) => {
  clearTimeout(timer)
  const summary = output.split(/\r?\n/).find(line => line.startsWith(GPU_PROBE_SUMMARY_PREFIX))
  if (timedOut || code !== 0 || !summary) {
    console.error(`GPU probe failed: code=${code}, signal=${signal}, report=${!!summary}, timedOut=${timedOut}`)
    process.exitCode = 1
    return
  }
  const verdict = summary.slice(GPU_PROBE_SUMMARY_PREFIX.length).split(' ')[0]
  if (requireAccelerated && verdict !== 'active') {
    console.error(`GPU probe: Chromium hardware acceleration is ${verdict}, not active`)
    process.exitCode = 3
  }
})