/** Real WebGPU present: incremental dirty tiles must match a cold full redraw. */
import { chromium } from '@playwright/test'
import { createServer } from 'vite'
import { writeFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'

const output = process.env.DESIGN_TEST_OUTPUT || '/tmp/dirty-tile-pixels.json'
const server = await createServer({
  root: fileURLToPath(new URL('..', import.meta.url)),
  configFile: fileURLToPath(new URL('../vite.config.ts', import.meta.url)),
  server: { host: '127.0.0.1', port: 0, strictPort: true },
})
await server.listen()
const base = server.resolvedUrls.local[0]
const browser = await chromium.launch({
  headless: true,
  channel: process.env.DESIGN_CHROME_CHANNEL || 'chrome',
  chromiumSandbox: process.env.DESIGN_CHROME_NO_SANDBOX === '1' ? false : true,
  args: ['--enable-unsafe-webgpu', '--use-angle=swiftshader', '--enable-features=Vulkan', '--disable-dev-shm-usage'],
})
try {
  const page = await browser.newPage()
  page.on('pageerror', error => console.error('PAGE', error))
  await page.goto(base + 'scripts/dirty-tile-pixels.html', { waitUntil: 'domcontentloaded' })
  await page.waitForFunction(() => {
    const text = document.querySelector('#result')?.textContent || ''
    return text.startsWith('{')
  }, null, { timeout: 120000 })
  const text = await page.locator('#result').innerText()
  await writeFile(output, text)
  console.log(text)
  const report = JSON.parse(text)
  if (!report.ok || report.gpuErrors.length || report.cases.some(
    row => !row.nonempty || row.differingBytes !== 0 || row.reused !== row.shouldReuse,
  )) process.exitCode = 1
} finally {
  await browser.close()
  await server.close()
}
