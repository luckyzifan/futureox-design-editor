import { describe, expect, test } from 'vitest'
import { evaluateShader, renderShaderRgba, shaderPreviewDataUrl } from './shader-eval'
import { makeShaderDefinition } from './shader-model'
import {
  drawCodeLayerCommands,
  sanitizeCodeLayerCommands,
  validCodeLayerColor,
} from './code-layer'
import { runCodeLayer } from './code-layer-sandbox'
import { resolveVariantAxisBinding, variantAxisValueMatches } from './variant-bindings'
import { blank, node, paint, validateDocument, type DesignDocument } from './model'
import { emptySystem } from './design-system'
import { insertInstance } from './components'
import { svgColorParser, svgColorWithAlphaParser } from './svg-color'
import { importSvg } from './import-svg'

describe('#6859 WGSL CPU shader evaluator parity (broadcast, swizzle l-value, truncated %)', () => {
  test('supports scalar broadcast vector constructors and renders exact pixels & PNG preview', () => {
    const shader = makeShaderDefinition({
      id: 'broadcast-6859',
      name: 'Broadcast',
      source: `@fragment fn main(@location(0) uv: vec2<f32>) -> @location(0) vec4<f32> {
        let c = vec3f(0.5);
        return vec4f(c, 1.0);
      }`,
    })
    expect(evaluateShader(shader, [0.5, 0.5], [16, 16])).toEqual([0.5, 0.5, 0.5, 1])
    const img = renderShaderRgba(shader, 4, 4)
    expect(Array.from(img.data.slice(0, 4))).toEqual([128, 128, 128, 255])
    expect(shaderPreviewDataUrl(shader, 4, 4)?.startsWith('data:image/png;base64,')).toBe(true)

    const allVecSizes = makeShaderDefinition({
      id: 'broadcast-all-6859',
      name: 'Broadcast All',
      source: `@fragment fn main(@location(0) uv: vec2<f32>) -> @location(0) vec4<f32> {
        let a = vec2f(0.25);
        let b = vec4<f32>(0.75);
        let z = vec3f();
        return vec4<f32>(a.x, a.y + z.x, b.z, 1.0);
      }`,
    })
    expect(evaluateShader(allVecSizes, [0.5, 0.5], [16, 16])).toEqual([0.25, 0.25, 0.75, 1])

    // Invalid arity must still fail closed.
    const badVec = makeShaderDefinition({
      id: 'bad-vec-6859',
      name: 'Bad Vec',
      source: `@fragment fn main(@location(0) uv: vec2<f32>) -> @location(0) vec4<f32> {
        let c = vec3f(vec2f(0.5, 0.5));
        return vec4f(c, 1.0);
      }`,
    })
    expect(() => evaluateShader(badVec, [0.5, 0.5], [16, 16])).toThrow(/arity/)
  })

  test('supports component, swizzle, index and compound assignments with WGSL value semantics', () => {
    const single = makeShaderDefinition({
      id: 'assign-single-6859',
      name: 'Assign Single',
      source: `@fragment fn main(@location(0) uv: vec2<f32>) -> @location(0) vec4<f32> {
        var c = vec4f(0.0, 0.0, 0.0, 1.0);
        c.x = 1.0;
        return c;
      }`,
    })
    expect(evaluateShader(single, [0.5, 0.5], [16, 16])).toEqual([1, 0, 0, 1])

    const compound = makeShaderDefinition({
      id: 'assign-compound-6859',
      name: 'Assign Compound',
      source: `@fragment fn main(@location(0) uv: vec2<f32>) -> @location(0) vec4<f32> {
        var c: vec4<f32>;
        c.rg = vec2f(0.2, 0.4);
        c.b = 0.8;
        c.a = 1.0;
        c.rg += vec2f(0.3, 0.1);
        c.rgb *= 0.5;
        c[0] += 0.25;
        return c;
      }`,
    })
    const [r, g, b, a] = evaluateShader(compound, [0.5, 0.5], [16, 16])
    expect(r).toBeCloseTo(0.5)
    expect(g).toBeCloseTo(0.25)
    expect(b).toBeCloseTo(0.4)
    expect(a).toBeCloseTo(1.0)

    const copySemantics = makeShaderDefinition({
      id: 'assign-copy-6859',
      name: 'Copy Semantics',
      source: `@fragment fn main(@location(0) uv: vec2<f32>) -> @location(0) vec4<f32> {
        var a = vec4f(0.0, 0.0, 0.0, 1.0);
        var b = a;
        b.x = 1.0;
        return a;
      }`,
    })
    expect(evaluateShader(copySemantics, [0.5, 0.5], [16, 16])).toEqual([0, 0, 0, 1])

    for (const badSource of [
      `@fragment fn main(@location(0) uv: vec2<f32>) -> @location(0) vec4<f32> { var c = vec4f(0.0); c.xx = vec2f(1.0, 0.5); return c; }`,
      `@fragment fn main(@location(0) uv: vec2<f32>) -> @location(0) vec4<f32> { var v = vec3f(0.0); v.w = 1.0; return vec4f(v, 1.0); }`,
      `@fragment fn main(@location(0) uv: vec2<f32>) -> @location(0) vec4<f32> { var c = vec4f(0.0); c.rg = 0.5; return c; }`,
      `@fragment fn main(@location(0) uv: vec2<f32>) -> @location(0) vec4<f32> { futureox.time = 1.0; return vec4f(1.0); }`,
    ]) {
      const bad = makeShaderDefinition({ id: `bad-${badSource.length}`, name: 'Bad', source: badSource })
      expect(() => evaluateShader(bad, [0.5, 0.5], [16, 16])).toThrow()
    }
  })

  test('implements WGSL §8.5 truncated remainder (%) for negative operands', () => {
    const negMod = makeShaderDefinition({
      id: 'neg-mod-6859',
      name: 'Neg Mod',
      source: `@fragment fn main(@location(0) uv: vec2<f32>) -> @location(0) vec4<f32> {
        let r = -1.0 % 2.0;
        return vec4f(r + 1.0, 0.0, 0.0, 1.0);
      }`,
    })
    expect(evaluateShader(negMod, [0.5, 0.5], [16, 16])).toEqual([0, 0, 0, 1])

    const signs = makeShaderDefinition({
      id: 'signs-mod-6859',
      name: 'Sign Mod',
      source: `@fragment fn main(@location(0) uv: vec2<f32>) -> @location(0) vec4<f32> {
        var v = vec2f(-5.0, 5.0);
        v %= vec2f(2.0, -2.0);
        let bothNeg = -5.0 % -2.0;
        return vec4f((v.x + 1.0) * 0.5, v.y * 0.5, (bothNeg + 1.0) * 0.5, 1.0);
      }`,
    })
    const [r, g, b, a] = evaluateShader(signs, [0.5, 0.5], [16, 16])
    expect(r).toBeCloseTo(0)
    expect(g).toBeCloseTo(0.5)
    expect(b).toBeCloseTo(0)
    expect(a).toBeCloseTo(1)
  })
})

describe('#6863 Code Layer sandbox path persistence, subpaths, and CSS Color 4 validation', () => {
  test('ctx.fill() preserves the current path so subsequent ctx.stroke() draws cleanly', async () => {
    const res = await runCodeLayer({
      source: `function render(ctx) {
        ctx.clear('#ffffff');
        ctx.beginPath();
        ctx.moveTo(10, 10);
        ctx.lineTo(150, 10);
        ctx.lineTo(150, 90);
        ctx.lineTo(10, 90);
        ctx.closePath();
        ctx.fill('#ff0000');
        ctx.stroke('#000000', 8);
      }`,
      width: 160,
      height: 100,
    })
    expect(res.ok).toBe(true)
    if (!res.ok) return
    expect(res.commands).toHaveLength(3)
    expect(res.commands[1]).toMatchObject({ op: 'path', close: true, fill: '#ff0000' })
    expect(res.commands[2]).toMatchObject({ op: 'path', close: true, stroke: '#000000', lineWidth: 8 })

    // Open path: fill implicitly closes, stroke stays open, and later path mutations do not alter prior fill.
    const openRes = await runCodeLayer({
      source: `function render(ctx) {
        ctx.beginPath();
        ctx.moveTo(0, 0);
        ctx.lineTo(50, 0);
        ctx.lineTo(50, 50);
        ctx.fill('#ff0000');
        ctx.lineTo(0, 50);
        ctx.stroke('#000000', 2);
      }`,
      width: 100,
      height: 100,
    })
    expect(openRes.ok).toBe(true)
    if (!openRes.ok) return
    expect(openRes.commands).toHaveLength(2)
    expect(openRes.commands[0]).toMatchObject({ op: 'path', points: [[0, 0], [50, 0], [50, 50]], close: true, fill: '#ff0000' })
    expect(openRes.commands[1]).toMatchObject({ op: 'path', points: [[0, 0], [50, 0], [50, 50], [0, 50]], close: false, stroke: '#000000', lineWidth: 2 })
  })

  test('multiple moveTo() calls produce separate subpaths without ghost connecting diagonals', async () => {
    const res = await runCodeLayer({
      source: `function render(ctx) {
        ctx.beginPath();
        ctx.moveTo(0, 0);
        ctx.lineTo(10, 0);
        ctx.moveTo(80, 80);
        ctx.lineTo(90, 80);
        ctx.stroke('#000000', 2);
      }`,
      width: 100,
      height: 100,
    })
    expect(res.ok).toBe(true)
    if (!res.ok) return
    expect(res.commands).toHaveLength(1)
    expect(res.commands[0]).toEqual({
      op: 'path',
      subpaths: [
        { points: [[0, 0], [10, 0]], close: false },
        { points: [[80, 80], [90, 80]], close: false },
      ],
      stroke: '#000000',
      lineWidth: 2,
    })

    const calls: string[] = []
    const context = {
      fillStyle: '', strokeStyle: '', lineWidth: 1, font: '', textBaseline: 'alphabetic' as const,
      clearRect() {}, fillRect() {}, strokeRect() {}, fillText() {}, arc() {}, setLineDash() {},
      beginPath() { calls.push('beginPath') },
      moveTo(x: number, y: number) { calls.push(`moveTo(${x},${y})`) },
      lineTo(x: number, y: number) { calls.push(`lineTo(${x},${y})`) },
      closePath() { calls.push('closePath') },
      fill() { calls.push('fill') },
      stroke() { calls.push('stroke') },
    }
    drawCodeLayerCommands(context as unknown as CanvasRenderingContext2D, res.commands, 100, 100)
    expect(calls).toEqual([
      'beginPath',
      'moveTo(0,0)',
      'lineTo(10,0)',
      'moveTo(80,80)',
      'lineTo(90,80)',
      'stroke',
    ])

    // Subpath total points remain bounded by maxPathPoints.
    expect(() => sanitizeCodeLayerCommands([{
      op: 'path',
      subpaths: [
        { points: [[0, 0], [1, 1], [2, 2]], close: false },
        { points: [[3, 3], [4, 4]], close: false },
      ],
      stroke: '#000000',
    }], { maxCommands: 10, maxPathPoints: 4, maxTextChars: 32 })).toThrow(/invalid draw command/)
  })

  test('validCodeLayerColor rejects 5/7-digit hex and unsafe inputs while admitting Display P3 and CSS Color 4', async () => {
    for (const valid of [
      '#fff', '#ffff', '#123456', '#12345678',
      'transparent', 'red', 'rebeccapurple',
      'rgb(255, 0, 0)', 'rgba(255, 0, 0, 0.5)',
      'rgb(255 0 0 / 0.5)', 'rgb(100% 50% 0% / 50%)',
      'hsl(120deg 100% 50% / 50%)', 'hwb(120 10% 20% / 0.8)',
      'oklch(0.6 0.2 120 / 50%)',
      'color(display-p3 1 0 0)',
      'color(display-p3 1 0 0 / 0.5)',
      'color(display-p3 100% 50% 0% / 50%)',
      'color(srgb 0.2 0.4 0.8 / 50%)',
    ]) {
      expect(validCodeLayerColor(valid), valid).toBe(true)
    }

    for (const invalid of [
      '#1', '#12', '#12345', '#1234567', '#123456789', '#gggggg',
      'notacolor', 'url(https://evil.test)', 'expression(1)', 'javascript:alert(1)',
      'var(--accent)', 'calc(1px)',
      'color(unknown 1 0 0)', 'color(display-p3 1 0)', 'color(display-p3 1 NaN 0)',
      'rgb(255, 0, 0 / 0.5)', 'rgb(255, 50%, 0)',
    ]) {
      expect(validCodeLayerColor(invalid), invalid).toBe(false)
    }

    const p3Run = await runCodeLayer({
      source: `function render(ctx) {
        ctx.fillRect(0, 0, 50, 50, 'color(display-p3 1 0 0)');
        ctx.fillRect(50, 0, 50, 50, 'rgb(255 0 0 / 0.5)');
      }`,
      width: 100,
      height: 50,
    })
    expect(p3Run.ok).toBe(true)
    if (p3Run.ok) {
      expect(p3Run.commands).toEqual([
        { op: 'fillRect', x: 0, y: 0, width: 50, height: 50, color: 'color(display-p3 1 0 0)' },
        { op: 'fillRect', x: 50, y: 0, width: 50, height: 50, color: 'rgb(255 0 0 / 0.5)' },
      ])
    }
  })
})

describe('#6978 Component variant boolean variable binding for On/Off and Yes/No axes', () => {
  function makeBooleanVariantDoc(axis: string, values: string[], flag: boolean): { doc: DesignDocument; instId: string; memberIds: string[] } {
    const doc = blank('Variant boolean #6978')
    doc.schemaVersion = 39
    const system = (doc.designSystem = emptySystem())
    system.collections.modes = { name: 'Modes', modes: ['Default'], defaultMode: 'Default' }
    system.activeModes.modes = 'Default'
    system.variables.vActive = { name: 'isActive', collection: 'modes', kind: 'boolean', values: { Default: flag } }

    const set = node('section', 0, 0, 300, 140)
    set.name = 'Switch'
    set.componentSet = true
    const memberIds: string[] = []
    values.forEach((value, index) => {
      const member = node('frame', index * 100, 20, 80, 40)
      member.name = `${axis}=${value}`
      member.component = { variants: { [axis]: value }, properties: {} }
      member.fills = [paint(index === 0 ? '#9ca3af' : '#22c55e')]
      doc.nodes[member.id] = member
      set.children.push(member.id)
      memberIds.push(member.id)
    })
    doc.nodes[set.id] = set
    doc.pages[0].children.push(set.id)
    const instId = insertInstance(doc, memberIds[0], doc.pages[0].id, { x: 0, y: 180 })
    doc.nodes[instId].bindings = { [`componentVariants.${axis}`]: 'vActive' }
    validateDocument(doc)
    return { doc, instId, memberIds }
  }

  test('matches On/Off, Yes/No, and True/False 2-value pairs case-insensitively', () => {
    expect(variantAxisValueMatches('On', 'boolean', true)).toBe(true)
    expect(variantAxisValueMatches('Off', 'boolean', false)).toBe(true)
    expect(variantAxisValueMatches('Yes', 'boolean', true)).toBe(true)
    expect(variantAxisValueMatches('No', 'boolean', false)).toBe(true)
    expect(variantAxisValueMatches('On', 'boolean', false)).toBe(false)

    for (const [axis, off, on] of [
      ['Active', 'Off', 'On'],
      ['Selected', 'No', 'Yes'],
      ['Enabled', 'False', 'True'],
      ['Power', 'OFF', 'ON'],
    ] as const) {
      const onCase = makeBooleanVariantDoc(axis, [off, on], true)
      const onResolved = resolveVariantAxisBinding(onCase.doc, onCase.instId, axis)
      expect(onResolved?.status).toBe('matched')
      expect(onResolved?.targetId).toBe(onCase.memberIds[1])

      const offCase = makeBooleanVariantDoc(axis, [off, on], false)
      const offResolved = resolveVariantAxisBinding(offCase.doc, offCase.instId, axis)
      expect(offResolved?.status).toBe('matched')
      expect(offResolved?.targetId).toBe(offCase.memberIds[0])
    }
  })

  test('strictly rejects non-2-value or non-boolean axes', () => {
    for (const values of [
      ['Off', 'On', 'Auto'],
      ['No', 'Yes', 'Maybe'],
      ['False', 'True', 'Mixed'],
      ['Off', 'Idle'],
      ['On', 'False'],
      ['On'],
    ]) {
      const { doc, instId } = makeBooleanVariantDoc('State', values, true)
      expect(resolveVariantAxisBinding(doc, instId, 'State')?.status, values.join('/')).toBe('unmatched')
    }
  })
})

describe('#6959 SVG mixed Display P3 + sRGB gradients and CSS Color 4 percentage channels/alpha', () => {
  test('allows independent Display P3 layers and sRGB gradients to coexist losslessly while rejecting single mixed-space gradients', () => {
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="200" height="100">
      <defs>
        <linearGradient id="g">
          <stop offset="0%" stop-color="#ff0000"/>
          <stop offset="100%" stop-color="#0000ff"/>
        </linearGradient>
        <radialGradient id="rg">
          <stop offset="0%" stop-color="#00ff00" stop-opacity="0.5"/>
          <stop offset="100%" stop-color="color(srgb 0% 0% 100% / 25%)"/>
        </radialGradient>
      </defs>
      <rect id="p3-rect" x="0" y="0" width="80" height="80" fill="color(display-p3 1 0 0)"/>
      <rect id="srgb-lin" x="100" y="0" width="80" height="80" fill="url(#g)"/>
      <rect id="srgb-rad" x="0" y="80" width="80" height="20" fill="url(#rg)"/>
    </svg>`
    const doc = validateDocument(importSvg(svg).document)
    expect(doc.colorManagement?.documentSpace).toBe('display-p3')
    expect(doc.colorManagement?.compositingSpace).toBe('display-p3')
    expect(doc.schemaVersion).toBeGreaterThanOrEqual(38)

    const nodes = Object.values(doc.nodes)
    const p3Rect = nodes.find(n => n.name === 'p3-rect')!
    expect(p3Rect.fills[0].color).toBe('color(display-p3 1 0 0)')

    const srgbLin = nodes.find(n => n.name === 'srgb-lin')!
    expect(srgbLin.fills[0].kind).toBe('linear')
    expect(srgbLin.fills[0].colorInterpolation).toBe('rgb')
    expect(srgbLin.fills[0].stops.map(s => s.color)).toEqual([
      'color(srgb 1 0 0)',
      'color(srgb 0 0 1)',
    ])

    const srgbRad = nodes.find(n => n.name === 'srgb-rad')!
    expect(srgbRad.fills[0].kind).toBe('radial')
    expect(srgbRad.fills[0].colorInterpolation).toBe('rgb')
    expect(srgbRad.fills[0].stops.map(s => s.color)).toEqual([
      'color(srgb 0 1 0 / 0.5)',
      'color(srgb 0 0 1 / 0.25)',
    ])

    // Single gradient mixing P3 and sRGB stops must still fail closed.
    const mixedSingle = `<svg xmlns="http://www.w3.org/2000/svg" width="100" height="100">
      <defs>
        <linearGradient id="m">
          <stop offset="0%" stop-color="color(display-p3 1 0 0)"/>
          <stop offset="100%" stop-color="#000000"/>
        </linearGradient>
      </defs>
      <rect width="100" height="100" fill="url(#m)"/>
    </svg>`
    expect(() => importSvg(mixedSingle)).toThrow()
  })

  test('parses CSS Color 4 percentage channels and percentage alpha in color(display-p3 ...) and color(srgb ...)', () => {
    const parseAlpha = svgColorWithAlphaParser()
    const parse = svgColorParser()

    expect(parseAlpha('color(display-p3 1 0 0 / 50%)')).toEqual({ color: 'color(display-p3 1 0 0 / 0.5)', alpha: 1 })
    expect(parseAlpha('color(display-p3 100% 50% 0% / 50%)')).toEqual({ color: 'color(display-p3 1 0.5 0 / 0.5)', alpha: 1 })
    expect(parseAlpha('color(srgb 100% 0% 0%)')).toEqual({ color: 'color(srgb 1 0 0)', alpha: 1 })
    expect(parseAlpha('color(srgb 100% 50% 0% / 25%)')).toEqual({ color: 'color(srgb 1 0.5 0 / 0.25)', alpha: 1 })
    expect(parseAlpha('rgb(100% 50% 0%)')).toEqual({ color: '#ff8000', alpha: 1 })
    expect(parseAlpha('rgb(100% 50% 0% / 50%)')).toEqual({ color: '#ff8000', alpha: 0.5 })
    expect(parse('color(display-p3 100% 0% 50% / 50%)')).toBe('color(display-p3 1 0 0.5 / 0.5)')

    const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="200" height="100">
      <rect id="p3-pct" x="0" y="0" width="80" height="80" fill="color(display-p3 1 0 0 / 50%)"/>
      <rect id="srgb-pct" x="100" y="0" width="80" height="80" fill="color(srgb 100% 0% 0%)"/>
    </svg>`
    const doc = validateDocument(importSvg(svg).document)
    const nodes = Object.values(doc.nodes)
    expect(nodes.find(n => n.name === 'p3-pct')!.fills[0].color).toBe('color(display-p3 1 0 0 / 0.5)')
    expect(nodes.find(n => n.name === 'srgb-pct')!.fills[0].color).toBe('color(srgb 1 0 0)')

    // Out-of-range percentages must fail closed.
    for (const badP3 of [
      'color(display-p3 -10% 0% 0%)',
      'color(display-p3 110% 0% 0%)',
      'color(display-p3 100% 0% 0% / 150%)',
      'color(display-p3 100% 0% 0% / -5%)',
    ]) {
      expect(() => parseAlpha(badP3), badP3).toThrow(/P3/)
    }
    for (const badSrgb of [
      'color(srgb -10% 0% 0%)',
      'color(srgb 110% 0% 0%)',
      'color(srgb 100% 0% 0% / 150%)',
    ]) {
      expect(() => parseAlpha(badSrgb), badSrgb).toThrow(/不支持/)
    }
  })
})
