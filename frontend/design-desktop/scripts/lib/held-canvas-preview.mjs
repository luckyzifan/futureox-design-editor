import assert from 'node:assert/strict'

// Test-only probes. Keep the pointer down. A request is not a frame.
// A document/resize preview may never enter the worker pose queue.
export async function heldState(canvas) {
  return canvas.evaluate(el => {
    const c = el.querySelector('canvas.kernel-compositor')
    const outline = el.querySelector('[data-testid=canvas-selection-outline]')
    if (!c || !outline) throw Error('Unavailable canvas or selection')
    const box = outline.getBoundingClientRect()
    return {
      moves: Number(c.dataset.interactionMoves || 0),
      shown: Number(c.dataset.contentSequence || 0),
      active: c.dataset.interactionActive === 'true',
      warming: c.dataset.interactionWarming === 'true',
      failed: !!c.dataset.interactionError && c.dataset.interactionError !== 'undefined',
      box: [box.x, box.y, box.width, box.height],
    }
  })
}

export function acceptedHold(before, sample) {
  if (sample.failed || sample.warming || !sample.box.every(Number.isFinite) ||
      sample.box[2] <= 0 || sample.box[3] <= 0) return false
  if (sample.moves > before.moves)
    return sample.active && sample.shown === sample.moves
  return sample.moves === before.moves && sample.box.some((n, i) => Math.abs(n - before.box[i]) > 0.25)
}

export async function waitForHeld(canvas, before) {
  const start = performance.now()
  let prior, frames = 0
  while (performance.now() - start < 15000) {
    await canvas.evaluate(() => new Promise(resolve => requestAnimationFrame(() => resolve())))
    const current = await heldState(canvas)
    assert(!current.failed, 'Held gesture reported a renderer error')
    if (acceptedHold(before, current)) {
      if (prior && prior.moves === current.moves && prior.shown === current.shown &&
          current.box.every((v, i) => v === prior.box[i])) {
        if (++frames === 2) return { route: current.moves > before.moves ? 'presented' : 'geometry',
          delayMs: performance.now() - start }
      } else frames = 0
      prior = current
    } else { prior = undefined; frames = 0 }
  }
  throw Error('Held preview never reached the submitted pose or stable resize geometry')
}
