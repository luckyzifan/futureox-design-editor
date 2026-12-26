// Optional isolated Windows benchmark. Durations describe DOM-observed
// frame readiness and input catch-up, never physical presentation rate.
import assert from 'node:assert/strict'
import { assertNativeZoomFrame, waitForNativeZoomFrame } from './high-zoom-contract.mjs'

export async function firstEditorPicture(page) {
  const handle = await page.waitForFunction(() => {
    const p = document.querySelector('.kernel-presentation[data-presentation-ready="true"][data-preview-active="false"]')
    if (!p || !p.dataset.displayedDocument || p.dataset.displayedDocument !== p.dataset.requestedDocument ||
      p.dataset.displayedEpoch !== p.dataset.requestedEpoch || p.dataset.fallbackPhase !== 'none') return false
    const backend = p.dataset.presentationBackend
    if (backend === 'cpu' && !p.querySelector('canvas.kernel-surface[data-frame-visible="true"]')) return false
    return backend === 'cpu' || backend === 'gpu' ? backend : false
  }, undefined, { timeout: 180000 })
  try { return await handle.jsonValue() } finally { await handle.dispose() }
}

export async function measureWindowsPan(page) {
  const canvas = page.getByTestId('canvas').first()
  const bounds = await canvas.boundingBox()
  assert.ok(bounds && bounds.width > 360 && bounds.height > 210)
  const position = () => page.evaluate(() => {
    const p = document.querySelector('.kernel-presentation[data-presentation-backend="gpu"]')
    return [Number(p?.dataset.cameraX), Number(p?.dataset.cameraY)]
  })
  const initial = await position()
  assert.ok(initial.every(Number.isFinite))
  const x = bounds.x + bounds.width * .4
  const y = bounds.y + bounds.height * .4
  await page.mouse.move(x, y)
  await page.keyboard.down('Space')
  const start = performance.now()
  try {
    await page.mouse.down()
    for (let i = 1; i <= 30; i++) {
      await page.mouse.move(x + i * 4, y + 2 * i + 12 * Math.sin(i * Math.PI / 15))
    }
  } finally {
    await page.mouse.up()
    await page.keyboard.up('Space')
  }
  const released = performance.now()
  await page.waitForFunction(([x, y]) => {
    const p = document.querySelector('.kernel-presentation[data-presentation-backend="gpu"]')
    const nextX = Number(p?.dataset.cameraX), nextY = Number(p?.dataset.cameraY)
    return Number.isFinite(nextX) && Number.isFinite(nextY) && (x !== nextX || y !== nextY)
  }, initial, { timeout: 15000 })
  const { current } = await waitForNativeZoomFrame(page, { timeoutMs: 60000 })
  assertNativeZoomFrame(current)
  const final = await position()
  assert.ok(final.every(Number.isFinite))
  assert.notDeepEqual(final, initial)
  return { inputMs: Math.round(released - start), catchupMs: Math.round(performance.now() - released) }
}
