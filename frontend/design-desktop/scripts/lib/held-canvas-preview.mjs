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
      samples: Number(c.dataset.interactionSamples || 0),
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
  // Non-pose captures do not advance contentSequence. A changed outline
  // alone can precede the first real image by several hundred milliseconds.
  return sample.moves === before.moves && sample.active && sample.samples > before.samples &&
    sample.box.some((n, i) => Math.abs(n - before.box[i]) > 0.25)
}

export async function waitForHeld(canvas, before) {
  const start = performance.now()
  let prior, frames = 0, lastChange = start
  while (performance.now() - start < 15000) {
    await canvas.evaluate(() => new Promise(resolve => requestAnimationFrame(() => resolve())))
    const current = await heldState(canvas)
    assert(!current.failed, 'Held gesture reported a renderer error')
    if (acceptedHold(before, current)) {
      if (prior && prior.moves === current.moves && prior.shown === current.shown && prior.samples === current.samples &&
          current.box.every((v, i) => v === prior.box[i])) {
        // A second capture can be pending behind the first. Report this as
        // sample stability, never as an acknowledgement of pointer identity.
        const pose = current.moves > before.moves
        if (++frames >= 2 && (pose || performance.now() - lastChange >= 1500))
          return { route: pose ? 'presented' : 'sampled',
          delayMs: performance.now() - start }
      } else { frames = 0; lastChange = performance.now() }
      prior = current
    } else { prior = undefined; frames = 0 }
  }
  throw Error('Held preview never reached the submitted pose or stable capture')
}
