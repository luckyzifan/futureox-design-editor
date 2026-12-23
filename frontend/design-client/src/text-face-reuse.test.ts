// Baseline contracts; the font-face cache experiments were not adopted.

import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { expect, test } from 'vitest'
import { VectorEngine } from './generated/design-kernel/design_kernel'

function pressureNode() {
  return {
    id: 't',
    kind: 'text',
    text: '中'.repeat(80),
    fontSize: 20,
    width: 251.375,
    height: 30,
    textStyle: { wrap: true, paragraphIndent: 25, letterSpacing: -0.375 },
    textRuns: Array.from({ length: 80 }, (_, i) => ({
      start: i,
      end: i + 1,
      weight: 100 + (i % 40) * 20.125,
      fontSize: 12 + (i % 3) * 3.125,
      color: i % 2 ? '#112233' : '#cc2255',
      underline: i % 3 === 0,
    })),
  }
}
function withEngine(run: (engine: VectorEngine) => void) {
  const engine = new VectorEngine()
  try {
    engine.load_font(
      new Uint8Array(readFileSync(new URL('../public/fonts/NotoSansSC.ttf', import.meta.url))),
    )
    run(engine)
  } finally {
    engine.free()
  }
}
test('real WASM forty-weight rich text preserves pinned baseline geometry and outlines exactly', () => {
  withEngine((engine) => {
    const value = engine.text_layout(JSON.stringify(pressureNode()))
    // The interactive layout query carries line metrics (inlineStart and
    // baselineOffset) in addition to the persisted layout wire format.
    expect(createHash('sha256').update(value).digest('hex')).toBe(
      'd3286388fffab57f6bc4d109ed341392348102d3015fd14bd3d2d5c446eb321d',
    )
    const result = JSON.parse(value)
    expect([result.width, result.height, result.lines.length, result.glyphs.length]).toEqual([
      251.125, 135, 5, 80,
    ])
    expect(new Set(result.glyphs.map((glyph: { weight: number }) => glyph.weight)).size).toBe(40)
    expect(result.spans).toHaveLength(80)
    expect(result.spans.every((span: { path: string }) => span.path.startsWith('M'))).toBe(true)
    expect(result.lines.every((line: { inlineStart: number; baselineOffset: number }) =>
      typeof line.inlineStart === 'number' && typeof line.baselineOffset === 'number')).toBe(true)
    // Removing the query-only line metrics must reproduce the pinned persisted
    // geometry and outline digest shared with the Rust contract test.
    const persisted = value
      .replace(/,"inlineStart":[^,}]+/g, '')
      .replace(/,"baselineOffset":[^,}]+/g, '')
    expect(createHash('sha256').update(persisted).digest('hex')).toBe(
      '769247908b2805b016fb202ca78b615cfb584df9b041a0940acdf4b1d15ddfd9',
    )
  })
})
test('real WASM decoration bars stay with their owning spans and coalesce only within a span', () => {
  const render = (engine: VectorEngine, text: string, runs: object[]) => {
    const value = engine.text_layout(
      JSON.stringify({ id: 't', kind: 'text', text, fontSize: 40, width: 400, height: 80, textStyle: {}, textRuns: runs }),
    )
    return JSON.parse(value)
  }
  withEngine((engine) => {
    const mixed = render(engine, 'HHH', [
      { start: 0, end: 1, color: '#ff0000', underline: true },
      { start: 1, end: 2, color: '#0000ff', underline: true },
      { start: 2, end: 3, color: '#ff0000', underline: true },
    ])
    expect(mixed.spans).toHaveLength(3)
    for (const [index, span] of mixed.spans.entries()) {
      expect(span.path.match(/M/g)).toHaveLength(2)
      const glyph = mixed.glyphs[index]
      const bar = span.path.match(/M[-\d.]+ 50\.4 L[-\d.]+ 50\.4 L[-\d.]+ 52\.9 L[-\d.]+ 52\.9 Z/)
      expect(bar).not.toBeNull()
      expect(span.path).toContain(`M${glyph.x} 50.4 L${glyph.x + glyph.advance} 50.4`)
    }
    const same = render(engine, 'HH', [{ start: 0, end: 2, color: '#ff0000', underline: true }])
    expect(same.spans).toHaveLength(1)
    expect(same.spans[0].path.match(/M/g)).toHaveLength(3)
    expect(same.spans[0].path).toContain('M0 50.4 L58.24 50.4 L58.24 52.9 L0 52.9 Z')
  })
})
test('real WASM each measurement sees edits and does not retain a prior font lookup', () => {
  withEngine((engine) => {
    const n = pressureNode()
    const before = engine.text_layout(JSON.stringify(n))
    n.textRuns[0].weight = 799.125
    expect(engine.text_layout(JSON.stringify(n))).not.toBe(before)
    n.textRuns[0].weight = 100
    expect(engine.text_layout(JSON.stringify(n))).toBe(before)
    // A vanished font id degrades to the embedded default face instead of
    // failing the measurement — the historical hard error let one stale id
    // blank a whole canvas render. Runs use no fontId override, so the
    // layout itself is unchanged by the style slot.
    const degraded = JSON.parse(
      engine.text_layout(
        JSON.stringify({ ...n, textStyle: { ...n.textStyle, fontId: 'missing' } }),
      ),
    )
    expect(degraded.width).toBe(JSON.parse(before).width)
    expect(engine.text_layout(JSON.stringify(n))).toBe(before)
  })
})
