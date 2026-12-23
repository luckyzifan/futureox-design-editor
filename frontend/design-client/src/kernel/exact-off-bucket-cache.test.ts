import { expect, test } from 'vitest'
import { VectorEngine } from '../generated/design-kernel/design_kernel'
import { blank, node, paint } from '../model'

function fixture() {
  const d = blank(), shape = node('rectangle', 8.25, 10.75, 30, 22)
  shape.fills = [paint('#3284ee')]
  d.nodes[shape.id] = shape
  d.pages[0].children = [shape.id]
  const opts = { pageId: d.pages[0].id, width: 80, height: 64, view: { x: .125, y: .375, zoom: .7639 }, grid: false, transparent: false, rasterProfile: 'analytic' }
  const engine = new VectorEngine(), oracle = new VectorEngine()
  engine.load_document(JSON.stringify(d))
  oracle.load_document(JSON.stringify(d))
  return { d, shape, opts, engine, oracle }
}
function draw(e: VectorEngine, opts: object) {
  return e.render_rgba(JSON.stringify(opts))
}
function painted(e: VectorEngine) {
  return JSON.parse(e.stats()).nodes > 0
}
test('exact CPU RGBA off-bucket cache admits only a settled camera and preserves a two-frame budget', () => {
  const { opts, engine, oracle } = fixture()
  try {
    const settle = (o: typeof opts) => {
      const expected = draw(oracle, o)
      expect(draw(engine, o)).toEqual(expected); expect(painted(engine)).toBe(true)
      expect(draw(engine, o)).toEqual(expected); expect(painted(engine)).toBe(true)
      expect(draw(engine, o)).toEqual(expected); expect(painted(engine)).toBe(false)
      return expected
    }
    const cameras = [opts, ...[1, 2].map(dx => ({ ...opts, view: { ...opts.view, x: opts.view.x + dx } }))]
    const first = settle(cameras[0])
    // A one-off camera never writes a new exact frame.
    for (let i = 10; i < 16; i++) {
      const o = { ...opts, view: { ...opts.view, x: i + .125 } }
      expect(draw(engine, o)).toEqual(draw(oracle, o)); expect(painted(engine)).toBe(true)
    }
    expect(draw(engine, opts)).toEqual(first); expect(painted(engine)).toBe(false)
    settle(cameras[1]); settle(cameras[2])
    expect(draw(engine, opts)).toEqual(first); expect(painted(engine)).toBe(true)
  } finally { engine.free(); oracle.free() }
})
test('settled exact CPU RGBA bytes survive cancellation and invalidate on source changes', () => {
  const { d, shape, opts, engine, oracle } = fixture()
  try {
    const expected = draw(oracle, opts)
    for (let i = 0; i < 3; i++) expect(draw(engine, opts)).toEqual(expected)
    expect(painted(engine)).toBe(false)
    expect(() => engine.render_rgba_cancellable(JSON.stringify(opts), () => true)).toThrow(/PREVIEW_CANCELLED/)
    expect(draw(engine, opts)).toEqual(expected); expect(painted(engine)).toBe(false)
    shape.fills = [paint('#ef3120')]
    engine.load_document(JSON.stringify(d)); oracle.load_document(JSON.stringify(d))
    const changed = draw(oracle, opts)
    expect(changed).not.toEqual(expected)
    expect(draw(engine, opts)).toEqual(changed); expect(painted(engine)).toBe(true)
    expect(draw(engine, opts)).toEqual(changed); expect(painted(engine)).toBe(true)
    expect(draw(engine, opts)).toEqual(changed); expect(painted(engine)).toBe(false)
    engine.set_image_mips(true); oracle.set_image_mips(true)
    expect(draw(engine, opts)).toEqual(draw(oracle, opts)); expect(painted(engine)).toBe(true)
  } finally { engine.free(); oracle.free() }
})
test('export and screen-anchored checkerboard never enter the new off-bucket RGBA cache', () => {
  const { opts, engine, oracle } = fixture()
  try {
    for (const o of [{ ...opts, rasterProfile: 'figma' }, { ...opts, checkerboard: true }]) {
      const expected = draw(oracle, o)
      for (let i = 0; i < 3; i++) {
        expect(draw(engine, o)).toEqual(expected)
        expect(painted(engine)).toBe(true)
      }
    }
  } finally { engine.free(); oracle.free() }
})
