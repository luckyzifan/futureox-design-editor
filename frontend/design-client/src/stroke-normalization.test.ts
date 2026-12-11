import { Buffer } from 'node:buffer'
import { createHash } from 'node:crypto'
import { expect, test } from 'vitest'
import { VectorEngine, hit_test_device_json } from './generated/design-kernel/design_kernel'
import { opaqueStrokeOracle } from './sample-count-oracle'
const paint = { kind: 'solid', color: '#223344' }
function shape(cap: string, join: string, profile: boolean, dash: boolean) {
  const vertices = [
    { id: 'a', x: 0, y: 24 },
    { id: 'b', x: 10, y: 4 },
    { id: 'c', x: 22, y: 24 },
    { id: 'd', x: 38, y: 6 },
  ]
  const edges = vertices
    .slice(0, profile ? 4 : 3)
    .map((v, i) => ({ id: 'e' + i, from: v.id, to: vertices[(i + 1) % 4].id }))
  return {
    id: 'n',
    kind: 'rectangle',
    width: 40,
    height: 28,
    transform: [1, 0, 0.25, 1, 0, 0],
    network: { vertices, edges, fillRule: 'evenodd' },
    strokes: [
      {
        width: 2.75,
        cap,
        join,
        align: ['center', 'inside', 'outside'][['butt', 'square', 'round'].indexOf(cap)],
        paint,
        dash: dash ? '6 2 0 3' : '',
        dashOffset: dash ? -2.75 : 0,
        widthProfile: profile
          ? [
              { position: 0, left: 0.5, right: 1 },
              { position: 0.4, left: 1.5, right: 0.5 },
              { position: 1, left: 0.5, right: 1 },
            ]
          : [],
      },
    ],
  }
}
function document(n: ReturnType<typeof shape>, parent = 1) {
  return {
    schemaVersion: 1,
    id: 'd',
    name: 'stroke precision',
    pages: [{ id: 'p', name: 'p', background: '#ffffff', children: ['g'] }],
    nodes: {
      g: {
        id: 'g',
        kind: 'group',
        width: 1,
        height: 1,
        transform: [parent, 0, 0, parent, 0, 0],
        children: ['n'],
      },
      n,
    },
  }
}
function options(profile: string) {
  return {
    pageId: 'p',
    width: 64,
    height: 64,
    view: { x: 8, y: 8, zoom: 1 },
    transparent: true,
    rasterProfile: profile,
  }
}
const baseline = {
  analytic: 'f6171654156bba4b71eb3122d9ba44ab6546215b44348903d561aa4000863e3c',
  figma: '80070277f772eb2afcf82e33e8d544c249b8da07e42ab3c8e81ab5a191dc0056',
  figmaSubpixel: '82df0565940302d2a2cd0acd827ee2b03b1c331d3dedfe501cda81a24fc976fb',
}
// Replaying the 36 frames per profile at #1148 (db0fe129) reproduces the
// previous hashes. Clearing RGB at zero quantized alpha (#1483) changes 27
// transparent analytic pixels. The Figma stroke tolerance of 1/1024 device
// pixel (#1524) changes 302 Figma and 137 FigmaSubpixel pixels at rounded
// caps and joins. Applying just these contracts to that replay reproduces
// all three digests below. The fine profiles also check every pixel directly.
for (const raster of ['analytic', 'figma', 'figmaSubpixel'] as const)
  test(`ordinary stroke pixels satisfy the ${raster} precision contract`, () => {
    const engine = new VectorEngine(),
      hash = createHash('sha256')
    try {
      for (const cap of ['butt', 'square', 'round'])
        for (const join of ['miter', 'bevel', 'round'])
          for (const profile of [false, true])
            for (const dash of [false, true]) {
              const n = shape(cap, join, profile, dash)
              // Preserve the original baseline's direct-root scene structure.
              engine.load_document(
                JSON.stringify({
                  schemaVersion: 1,
                  id: 'd',
                  name: 'stroke precision',
                  pages: [{ id: 'p', name: 'p', background: '#ffffff', children: ['n'] }],
                  nodes: { n },
                }),
              )
              const bytes = engine.render_rgba(JSON.stringify(options(raster)))
              if (raster !== 'analytic') {
                const scene = JSON.parse(engine.compile_gpu(JSON.stringify(options(raster))))
                const reference = opaqueStrokeOracle(scene, 'n', [34, 51, 68], 64, 64)
                expect(Buffer.compare(bytes, reference), `${raster} ${cap} ${join} profile=${profile} dash=${dash}`).toBe(0)
              }
              hash.update(bytes)
            }
      expect(hash.digest('hex')).toBe(baseline[raster])
    } finally {
      engine.free()
    }
  }, raster === 'figmaSubpixel' ? 120_000 : 30_000) // 36 complete frames and the independent sample oracle.
// The subpixel profile compares the finest geometry. Keep the same
// complete per-frame assertions when the portable WASM runs on a busy host.
for (const raster of ['analytic', 'figma', 'figmaSubpixel'] as const) {
  test(`real WASM preserves nested tiny strokes across reflection, shear and width profiles in ${raster}`, () => {
    const engine = new VectorEngine(),
      scale = 2 ** 38,
      parent = 2 ** 19
    try {
      for (const affine of [
        [1, 0, 0, 1],
        [-1, 0, 0.4, 1],
        [1, 0.25, 0.5, 1],
        [0.2, 0, 0.25, 1],
      ])
        for (const profile of [false, true])
          for (const cap of ['butt', 'square', 'round']) {
            const n = shape(cap, 'round', profile, false)
            n.strokes[0].align = 'center'
            n.transform = [...affine, 20, 0]
            engine.load_document(JSON.stringify(document(n)))
            const expected = engine.render_rgba(JSON.stringify(options(raster)))
            const tiny = structuredClone(n)
            tiny.network.vertices = tiny.network.vertices.map((v) => ({
              ...v,
              x: v.x / scale,
              y: v.y / scale,
            }))
            tiny.strokes[0].width /= scale
            tiny.transform = [...affine.map((v) => v * parent), 20 / parent, 0]
            engine.load_document(JSON.stringify(document(tiny, parent)))
            const actual = engine.render_rgba(JSON.stringify(options(raster)))
            expect(Buffer.compare(actual, expected), `${raster} ${cap} profile=${profile} matrix=${affine}`).toBe(0)
            expect(actual.some((v, i) => i % 4 === 3 && v > 0)).toBe(true)
            // A subpixel-width stroke need not contain a fully opaque pixel.
            // Query the known centerline midpoint rather than assuming alpha=255.
            const x = affine[0] * 5 + affine[2] * 14 + 28,
              y = affine[1] * 5 + affine[3] * 14 + 8
            expect(
              hit_test_device_json(
                JSON.stringify(tiny),
                JSON.stringify([...affine.map((v) => v * scale), 28, 8]),
                x,
                y,
                0,
              ),
            ).toBe(true)
          }
    } finally {
      engine.free()
    }
  }, raster === 'figmaSubpixel' ? 120_000 : 30_000)
}
