import assert from 'node:assert/strict'
import { withMatrixPage } from './render-matrix-browser.mjs'

/** Compare the actual filtered float surface as well as the composed card.
 * The ordinary reference reads the painted frame directly. The negative
 * control deliberately drops the red painter so a vacuous comparison fails. */
export async function checkPaintedBackdrop(packet) {
  const results = await withMatrixPage(page => page.evaluate(async packet => {
    const { decodeScenePacket } = await import('/src/kernel/gpu/scene-packet.ts')
    const { createGpu } = await import('/src/kernel/gpu/factory.ts')
    const { initializeKernelModule } = await import('/src/kernel/module.ts')
    await initializeKernelModule()
    const scene = decodeScenePacket(Uint8Array.from(atob(packet), c => c.charCodeAt(0)))
    const original = scene.nodes.frost.analyticRegion.backdrop
    if (original.axes.length !== 6) throw Error('Expected a real six-pass source capture')
    const output = original.output, color = scene.nodes.board.fills[0].color, patch = scene.nodes.ink.rect
    // Place the transparent source boundary within the box support on all sides.
    const domain = { x: output.x - 39, y: output.y - 53, w: output.w + 197, h: output.h + 235 }
    const clipped = r => {
      const x = Math.max(r.x, domain.x), y = Math.max(r.y, domain.y)
      return { x, y, w: Math.max(0, Math.min(r.x + r.w, domain.x + domain.w) - x), h: Math.max(0, Math.min(r.y + r.h, domain.y + domain.h) - y) }
    }
    function passes(target) {
      let need = target
      const axes = []
      for (const { axis, radius } of [...original.axes].reverse()) {
        axes.push({ axis, radius, output: need })
        const reach = radius + 1
        need = clipped(axis === 0 ? { ...need, x: need.x - reach, w: need.w + 2 * reach }
          : { ...need, y: need.y - reach, h: need.h + 2 * reach })
      }
      return { input: need, output: target, axes: axes.reverse() }
    }
    const split = (start, length) => {
      const size = Math.floor(length / 2)
      return [[start, size], [start + size, length - size]]
    }
    const tiles = split(output.x, output.w).flatMap(([x, w]) => split(output.y, output.h).map(([y, h]) => passes({ x, y, w, h })))
    const digest = async v => Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',
      new Uint8Array(v.buffer, v.byteOffset, v.byteLength))), b => b.toString(16).padStart(2, '0')).join('')
    const rows = []
    const ordinary = passes(output)
    for (const [mode, capture] of [
      ['ordinary', ordinary], ['missing painter', { ...ordinary, baseColor: color }],
      ['painted', { ...ordinary, baseColor: color, sourcePatch: patch }],
      ['four tiles', { input: output, output, axes: [], baseColor: color, sourcePatch: patch, tiles }],
    ]) {
      const frost = { ...scene.nodes.frost, analyticRegion: { ...scene.nodes.frost.analyticRegion, backdrop: capture } }
      const gpu = await createGpu('webgpu', true, false, undefined, undefined, false, true, false, false, false, 2048)
      const filter = gpu.analyticBackdrop.bind(gpu)
      let filteredHash, alphaMin = 1, alphaMax = 0
      gpu.analyticBackdrop = async (source, plan) => {
        const plane = await filter(source, plan)
        if (plan.output.w === output.w && plan.output.h === output.h) {
          const values = await gpu.driver.readSurface(plane.texture)
          if (values.length !== output.w * output.h * 4) throw Error('Missing raw filter output')
          for (let i = 3; i < values.length; i += 4) { alphaMin = Math.min(alphaMin, values[i]); alphaMax = Math.max(alphaMax, values[i]) }
          filteredHash = await digest(values)
        }
        return plane
      }
      try {
        const frame = await gpu.render({ ...scene, nodes: { ...scene.nodes, frost } }, true, false)
        if (!(frame.linear instanceof Float32Array) || !filteredHash || !(alphaMin < 0.9 && alphaMax > alphaMin)) throw Error('Missing nonuniform float edge')
        rows.push({ mode, filteredHash, finalHash: await digest(frame.linear), alphaMin, alphaMax })
      } finally { gpu.dispose() }
    }
    return rows
  }, packet), { channel: 'chrome' })
  const [ordinary, missing, ...candidates] = results
  assert.notEqual(missing.filteredHash, ordinary.filteredHash)
  assert.notEqual(missing.finalHash, ordinary.finalHash)
  for (const candidate of candidates) {
    assert.equal(candidate.filteredHash, ordinary.filteredHash)
    assert.equal(candidate.finalHash, ordinary.finalHash)
  }
  return results
}
