/** Real WebGPU present: incremental dirty tiles must match a cold full redraw. */
import { chromium } from '@playwright/test'
import { createServer } from 'vite'
import { writeFile } from 'node:fs/promises'

const output = process.env.DESIGN_TEST_OUTPUT || '/tmp/dirty-tile-pixels.json'
const server = await createServer({
  root: new URL('..', import.meta.url).pathname,
  configFile: new URL('../vite.config.ts', import.meta.url).pathname,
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
    return text.startsWith('FAIL') || text.startsWith('{')
  }, null, { timeout: 120000 })
  const text = await page.locator('#result').innerText()
  await writeFile(output, text)
  console.log(text)
  if (text.startsWith('FAIL')) process.exitCode = 1
  else {
    const report = JSON.parse(text)
    for (const row of report.cases) {
      if (row.maxChannelDelta !== 0 || !row.lengthEqual || row.dirtyTilePresents < 1)
        process.exitCode = 1
    }
    if (!(report.timing.dirtyPath.dirtyTilePresents >= 8) || report.timing.fullPath.dirtyTilePresents !== 0)
      process.exitCode = 1
  }
} finally {
  await browser.close()
  await server.close()
}
