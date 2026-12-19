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
  analytic: '4e97a799b8094e6dfdd491d67db8ac65c085cce6cd9111aa2f97988af72fd189',
  figma: 'aa46f76a643add12aefbb0aab98ca2fad4c49a21c2cd85ae7c566f11b6604231',
  figmaSubpixel: 'b9a7d73b644024da5b5fd722768df066a9a410aaf403c004d47b289c3e13de2d',
}
// #3711 preserves the zero-length on phase. Round and square caps paint a
// dot there. Keep the previous 6+5 replay as a second, independent control.
const withDots = {
  analytic: 'f9a09e146fdac9b18f1687d545129dcbb8d368e16ee2cac96d92b597d5b55171',
  figma: '2537b4f330f099adf40f692df701a52b889b8e5ca2163bfd0df819068821dca7',
  figmaSubpixel: 'bd1328b48fcf0505ee321421a9f5ea017e8fccc8ae36732b20ed51312f4967e5',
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
      hash = createHash('sha256'), dotted = createHash('sha256')
    try {
      for (const cap of ['butt', 'square', 'round'])
        for (const join of ['miter', 'bevel', 'round'])
          for (const profile of [false, true])
            for (const dash of [false, true]) {
              const n = shape(cap, join, profile, dash)
              // Preserve the original baseline's direct-root scene structure.
              const render = () => {
                engine.load_document(JSON.stringify({
                  schemaVersion: 1,
                  id: 'd',
                  name: 'stroke precision',
                  pages: [{ id: 'p', name: 'p', background: '#ffffff', children: ['n'] }],
                  nodes: { n },
                }))
                return engine.render_rgba(JSON.stringify(options(raster)))
              }
              const bytes = render()
              if (raster !== 'analytic') {
                const scene = JSON.parse(engine.compile_gpu(JSON.stringify(options(raster))))
                const reference = opaqueStrokeOracle(scene, 'n', [34, 51, 68], 64, 64)
                expect(Buffer.compare(bytes, reference), `${raster} ${cap} ${join} profile=${profile} dash=${dash}`).toBe(0)
              }
              dotted.update(bytes)
              if (dash) {
                n.strokes[0].dash = '6 5'
                const control = render()
                if (cap === 'butt') expect(Buffer.compare(bytes, control)).toBe(0)
                hash.update(control)
              } else hash.update(bytes)
            }
      expect(hash.digest('hex')).toBe(baseline[raster])
      expect(dotted.digest('hex')).toBe(withDots[raster])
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
