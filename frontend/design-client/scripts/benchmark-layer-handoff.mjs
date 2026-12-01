// Run from the repository root via node scripts/run-test.mjs -- node frontend/design-client/scripts/benchmark-layer-handoff.mjs
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { chromium } from '@playwright/test'
import { createServer } from 'vite'

const root = fileURLToPath(new URL('..', import.meta.url))
const input = await readFile(join(root, '../../testing/fixtures/user-regression-20261109/01有料素材.fig'))
const sha256 = createHash('sha256').update(input).digest('hex')
assert.equal(sha256, '90eb4dc4d09b67cbcc7afa790bb373c28560f97e2111e8adfcfa269bc2afb82c')
const server = await createServer({
  root, configFile: false, logLevel: 'warn',
  server: { host: '127.0.0.1', port: 0, hmr: false },
  optimizeDeps: { entries: ['scripts/layer-handoff-browser.tsx'] },
})
let browser
try {
  await server.listen()
  const origin = server.resolvedUrls.local[0]
  browser = await chromium.launch({ headless: true, executablePath: process.env.CHROMIUM_PATH })
  const page = await browser.newPage({ viewport: { width: 1280, height: 820 }, deviceScaleFactor: 1 })
  const errors = []
  page.on('pageerror', error => errors.push(error.message))
  await page.route('**/handoff.fig', route => route.fulfill({ body: input }))
  await page.route('**/handoff.html', route => route.fulfill({ contentType: 'text/html', body: '<!doctype html><div id="root"></div>' }))
  await page.goto(new URL('handoff.html', origin).href)
  const result = await page.evaluate(async () => (await import('/scripts/layer-handoff-browser.tsx')).measureLayers())
  assert.deepEqual(errors, [])
  console.log(JSON.stringify({ browser: browser.version(), fixtureSha256: sha256, ...result }))
} finally {
  try { await browser?.close() } finally { await server.close() }
}
