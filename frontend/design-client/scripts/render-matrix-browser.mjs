import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { chromium } from '@playwright/test'
import { createServer } from 'vite'

export function matrixBuildIdentity() {
  const root = fileURLToPath(new URL('../../../', import.meta.url))
  const wasm = readFileSync(new URL('../public/kernel/design_kernel_bg.wasm', import.meta.url))
  return {
    sourceCommit: execFileSync('git', ['rev-parse', 'HEAD'], { cwd: root, encoding: 'utf8' }).trim(),
    dirty: Boolean(execFileSync('git', ['status', '--porcelain'], { cwd: root, encoding: 'utf8' }).trim()),
    wasmSha256: createHash('sha256').update(wasm).digest('hex'),
  }
}

export async function withMatrixPage(action, { headless = true, channel = process.env.PLAYWRIGHT_CHROMIUM_CHANNEL, windowsPrograms = false } = {}) {
  const root = fileURLToPath(new URL('../', import.meta.url))
  const server = await createServer({
    root,
    logLevel: 'warn',
    server: { host: '127.0.0.1', port: 0, strictPort: true },
  })
  let browser
  try {
    await server.listen()
    browser = await chromium.launch({ headless, channel, chromiumSandbox: true })
    const page = await browser.newPage()
    if (windowsPrograms && process.platform === 'win32') {
      // gpu-check imports the client as a module. Pin the test host before
      // that first import, just as Electron preload does on Windows.
      const { selectGpuColdStartPrograms } = await import('../../design-desktop/src/gpu-preference.mjs')
      await page.addInitScript(enabled => {
        Object.defineProperty(window, 'coreDesktop', { value: Object.freeze({
          version: 1, platform: 'win32', renderPolicy: Object.freeze({ cpuOnly: false }), gpuColdStartPrograms: enabled,
        }) })
      }, selectGpuColdStartPrograms(undefined))
    }
    await page.goto(new URL('gpu-check.html', server.resolvedUrls.local[0]).href)
    return await action(page, browser.version())
  } finally {
    await browser?.close()
    await server.close()
  }
}
