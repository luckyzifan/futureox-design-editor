// Fault injection for the isolated editor only. Do not profile a patched Worker.
import assert from 'node:assert/strict'
import { setTimeout as pause } from 'node:timers/promises'

export async function installPanDelay(page) {
  await page.addInitScript(() => {
    const held = []
    let armed = false
    window.Worker = class extends Worker {
      constructor(...args) {
        super(...args)
        this.addEventListener('message', event => {
          const frame = event.data?.presentation
          if (!armed || !frame?.bitmap || !frame.presented || held.length >= 2) return
          event.stopImmediatePropagation()
          held.push(() => this.dispatchEvent(new MessageEvent('message', { data: event.data })))
        }, true)
      }
    }
    window.armPanDelay = () => { armed = true }
    window.finishPanDelay = () => {
      armed = false
      const count = held.length
      const surface = document.querySelector('.kernel-presentation')
      const preview = surface?.dataset.previewActive === 'true'
      const ready = surface?.dataset.presentationReady === 'true'
      for (const deliver of held.splice(0)) deliver()
      return { count, preview, ready }
    }
  })
  await page.reload()
  await page.locator('.app-shell[data-editor-ready="true"]').waitFor({ timeout: 45000 })
}

export async function checkPanRelease({ page, canvas, cdp, x, y, ready, pixels, open }) {
  const samples = []
  for (const distance of [120, 64, 240, 48]) {
    await canvas.focus()
    await page.mouse.move(x, y)
    await page.keyboard.down('Space')
    await page.mouse.down()
    await pause(60)
    await page.evaluate(() => window.armPanDelay())
    const move = (dx, dy) => cdp.send('Input.dispatchMouseEvent', {
      type: 'mouseMoved', button: 'left', buttons: 1, x: x + dx, y: y + dy,
    })
    for (let i = 1; i <= 24; i++) {
      await move(Math.round(distance * i / 24), Math.round(distance * i / 72))
      await pause(8)
    }
    await pause(100)
    await move(0, 0)
    await page.mouse.up()
    await page.keyboard.up('Space')
    await pause(20)
    const observation = await page.evaluate(() => window.finishPanDelay())
    samples.push(observation)
    assert.ok(!observation.preview || !observation.ready, 'a projected pan was marked ready')
    await ready()
    assert.deepEqual(await pixels(), open, 'the pan did not restore exact pixels')
    await pause(400)
    assert.deepEqual(await pixels(), open, 'a delayed bitmap replaced the settled frame')
  }
  assert.ok(samples.some(s => s.count && s.preview), 'the delayed pan path was not exercised')
  return samples
}
