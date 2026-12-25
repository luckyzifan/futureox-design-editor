import { afterEach, describe, expect, test, vi } from 'vitest'
import { unzipSync, strFromU8 } from 'fflate'
import { blank, defaultLayout, defaultSizing, node, paint, stroke } from './model'
import { emptySystem } from './design-system'
import { pathNetwork } from './path-network'
import { twTextDecoration } from './tailwind-code-utils'
import { exportDesignTailwindHtml, exportDesignTailwindZip, tailwindExportZip } from './tailwind-handoff'
// @ts-expect-error desktop host module has no TypeScript declarations
import { validateProductExport } from '../../design-desktop/src/product-export.mjs'

afterEach(() => {
  delete (globalThis as { window?: unknown }).window
})

describe('Tailwind CSS v4 HTML handoff export', () => {
  test('emits semantic Flex/Grid, spacing scale, typography, glass backdrop-blur, and escapes HTML', () => {
    const doc = blank('Hero <App>')
    const card = node('frame', 0, 0, 320, 180)
    card.name = 'Glass Card'
    card.layout = {
      mode: 'vertical',
      gap: 16,
      lineGap: 0,
      padding: [24, 24, 24, 24],
      wrap: false,
      justify: 'space-between',
      align: 'center',
      columns: 1,
      fillRows: false,
    }
    card.radii = [16, 16, 16, 16]
    card.fills = [{ ...card.fills[0], color: '#ffffff', opacity: 0.8 }]
    card.effects = [
      { id: 'fx1', kind: 'glass', visible: true, x: 0, y: 0, radius: 18, spread: 0, color: '#ffffff', opacity: 1, amount: 0 },
    ]
    const heading = node('text', 0, 0, 200, 40)
    heading.name = 'Title'
    heading.text = 'Hello <Tailwind> & Glass'
    heading.fontSize = 32
    heading.textStyle = {
      fontId: 'default',
      fallbacks: [],
      weight: 700,
      lineHeight: 1.25,
      letterSpacing: 0,
      wrap: true,
      align: 'start',
      direction: 'auto',
    }
    heading.fills = [{ ...heading.fills[0], color: '#0f172a', opacity: 1 }]
    card.children = [heading.id]

    doc.nodes[card.id] = card
    doc.nodes[heading.id] = heading
    doc.pages[0].children = [card.id]

    const result = exportDesignTailwindHtml(doc)
    expect(result.nodeCount).toBe(2)
    expect(result.truncated).toBe(false)
    expect(result.classesByNode[card.id]).toContain('flex flex-col')
    expect(result.classesByNode[card.id]).toContain('gap-4')
    expect(result.classesByNode[card.id]).toContain('p-6')
    expect(result.classesByNode[card.id]).toContain('rounded-2xl')
    expect(result.classesByNode[card.id]).toContain('backdrop-blur-[18px]')
    expect(result.classesByNode[card.id]).toContain('bg-[#ffffff]/80')
    expect(result.classesByNode[heading.id]).toContain('font-bold')
    expect(result.snippet).toContain('<h1')
    expect(result.snippet).toContain('Hello &lt;Tailwind&gt; &amp; Glass')
    expect(result.html).toContain('<title>Hero &lt;App&gt;</title>')

    const archive = unzipSync(tailwindExportZip(result))
    expect(strFromU8(archive['index.html'])).toBe(result.html)
    const manifest = JSON.parse(strFromU8(archive['tailwind-classes.json']))
    expect(manifest.nodeCount).toBe(2)
  })

  test('packages the fixed Tailwind handoff bundle under the dedicated host contract', async () => {
    const doc = blank('Tailwind ZIP')
    const card = node('frame', 0, 0, 120, 60)
    card.fills = [paint('#ff0000')]
    doc.nodes[card.id] = card
    doc.pages[0].children = [card.id]
    const result = exportDesignTailwindHtml(doc)
    const zip = tailwindExportZip(result)
    expect(validateProductExport('tailwind-zip', zip)).toEqual(Buffer.from(zip))
    expect(() => validateProductExport('html-zip', zip)).toThrow()

    const exportProductFile = vi.fn(async (_request: { kind: string; filename: string; bytes: Uint8Array }) => ({ status: 'ok' as const, displayName: 'Demo-tailwind.zip' }))
    Object.defineProperty(globalThis, 'window', { value: { coreDesktop: { version: 1, exportProductFile } }, configurable: true })
    const saved = await exportDesignTailwindZip(doc, 'Demo')
    expect(saved.status).toBe('ok')
    expect(exportProductFile).toHaveBeenCalledWith(expect.objectContaining({ kind: 'tailwind-zip', filename: 'Demo-tailwind.zip' }))
    expect(validateProductExport('tailwind-zip', exportProductFile.mock.calls[0][0].bytes)).toBeTruthy()
  })

  test('honors custom region and slice scope instead of exporting the whole page', () => {
    const doc = blank('Region Tailwind')
    const frame = node('frame', 0, 0, 900, 600)
    frame.fills = [paint('#ffffff')]
    const slice = node('slice', 100, 80, 180, 95)
    const inside = node('text', 112, 96, 160, 24)
    inside.name = 'Inside marker'
    inside.text = 'IN_REGION_TAILWIND_718'
    const outside = node('text', 500, 400, 180, 24)
    outside.name = 'Outside marker'
    outside.text = 'OUTSIDE_TAILWIND_824'
    frame.children = [slice.id, inside.id, outside.id]
    doc.nodes = { [frame.id]: frame, [slice.id]: slice, [inside.id]: inside, [outside.id]: outside }
    doc.pages[0].children = [frame.id]
    const result = exportDesignTailwindHtml(doc, {
      pageId: doc.pages[0].id,
      region: { bounds: { x: 100, y: 80, width: 180, height: 95 }, sliceId: slice.id, includesPageBackground: true },
    })
    expect(result.nodeCount).toBe(2)
    expect(result.html).toContain('IN_REGION_TAILWIND_718')
    expect(result.html).not.toContain('OUTSIDE_TAILWIND_824')
    expect(result.html).not.toContain(slice.id)
    expect(result.snippet).toContain('w-[180px] h-[95px]')
    expect(result.snippet).toContain('left-[-100px] top-[-80px]')
    expect(result.snippet).toContain('bg-[#ffffff]')
    expect(validateProductExport('tailwind-zip', tailwindExportZip(result))).toBeTruthy()
    expect(() => exportDesignTailwindHtml(doc, { region: { bounds: { x: 0, y: 0, width: 0, height: 10 } } })).toThrow()

    // Selecting a slice node directly uses the same captured-region scope.
    const selected = exportDesignTailwindHtml(doc, { pageId: doc.pages[0].id, nodeIds: [slice.id] })
    expect(selected.html).toContain('IN_REGION_TAILWIND_718')
    expect(selected.html).not.toContain('OUTSIDE_TAILWIND_824')
  })

  test('fixes opacity utility syntax, parent-axis fill sizing, and Display-P3 backgrounds', () => {
    const doc = blank('Tailwind syntax')
    doc.pages[0].background = 'color(display-p3 0.2 0.4 0.6)'
    const column = node('frame', 0, 0, 200, 160)
    column.layout = { ...defaultLayout(), mode: 'vertical', gap: 8, padding: [0, 0, 0, 0] }
    const row = node('frame', 0, 0, 200, 40)
    row.layout = { ...defaultLayout(), mode: 'horizontal', gap: 8, padding: [0, 0, 0, 0] }
    const verticalFill = node('rectangle', 0, 0, 180, 30)
    verticalFill.sizing = { ...defaultSizing(), width: 'fill', height: 'fixed' }
    verticalFill.fills = [{ ...paint('#ff0000'), opacity: 0.5 }]
    verticalFill.strokes = [{ ...stroke('#00ff00', 2), dash: '4 4' }]
    verticalFill.strokes[0].paint = { ...verticalFill.strokes[0].paint, opacity: 0.5 }
    const verticalHeightFill = node('rectangle', 0, 38, 60, 30)
    verticalHeightFill.sizing = { ...defaultSizing(), width: 'fixed', height: 'fill' }
    const horizontalFill = node('rectangle', 0, 0, 80, 20)
    horizontalFill.sizing = { ...defaultSizing(), width: 'fill', height: 'fixed' }
    column.children = [verticalFill.id, verticalHeightFill.id]
    row.children = [horizontalFill.id]
    doc.nodes = {
      [column.id]: column, [row.id]: row, [verticalFill.id]: verticalFill,
      [verticalHeightFill.id]: verticalHeightFill, [horizontalFill.id]: horizontalFill,
    }
    doc.pages[0].children = [column.id, row.id]
    const result = exportDesignTailwindHtml(doc)
    expect(result.snippet).toContain('bg-[color(display-p3_0.2_0.4_0.6)]')
    const verticalClasses = result.classesByNode[verticalFill.id]
    expect(verticalClasses).toContain('w-full')
    expect(verticalClasses).not.toContain('flex-1')
    expect(verticalClasses).toContain('bg-[#ff0000]/50')
    expect(verticalClasses).toContain('border-[#00ff00]/50')
    expect(verticalClasses).toContain('border-dashed')
    expect(result.classesByNode[verticalHeightFill.id]).toContain('flex-1')
    expect(result.classesByNode[horizontalFill.id]).toContain('flex-1')
  })

  test('emits 180-degree rotation, flips, and filters boolean operands and mask layers', () => {
    const doc = blank('Tailwind transforms')
    const shapes = [
      node('rectangle', 0, 0, 40, 20),
      node('rectangle', 50, 0, 40, 20),
      node('rectangle', 100, 0, 40, 20),
      node('rectangle', 150, 0, 40, 20),
    ]
    shapes[0].transform = [-1, 0, 0, -1, 0, 0]
    shapes[1].transform = [-1, 0, 0, 1, 50, 0]
    shapes[2].transform = [1, 0, 0, -1, 100, 0]
    shapes[3].transform = [0, 1, -1, 0, 150, 0]
    const composite = node('vector', 0, 40, 100, 100)
    composite.booleanOperation = 'union'
    const operandA = node('rectangle', 0, 40, 50, 50)
    const operandB = node('text', 0, 40, 50, 20)
    operandB.text = 'BOOLEAN_OPERAND_TEXT'
    composite.children = [operandA.id, operandB.id]
    const maskedParent = node('frame', 120, 40, 100, 100)
    const mask = node('rectangle', 0, 0, 20, 20)
    mask.mask = true
    mask.name = 'MASK_LAYER_NAME'
    maskedParent.children = [mask.id]
    doc.nodes = {
      ...Object.fromEntries(shapes.map(shape => [shape.id, shape])),
      [composite.id]: composite, [operandA.id]: operandA, [operandB.id]: operandB,
      [maskedParent.id]: maskedParent, [mask.id]: mask,
    }
    doc.pages[0].children = [...shapes.map(shape => shape.id), composite.id, maskedParent.id]
    const result = exportDesignTailwindHtml(doc)
    expect(result.classesByNode[shapes[0].id]).toContain('rotate-180')
    expect(result.classesByNode[shapes[1].id]).toContain('-scale-x-100')
    expect(result.classesByNode[shapes[2].id]).toContain('-scale-y-100')
    expect(result.classesByNode[shapes[3].id]).toContain('rotate-[90deg]')
    expect(result.html).not.toContain('BOOLEAN_OPERAND_TEXT')
    expect(result.html).not.toContain(mask.id)
    expect(result.classesByNode[mask.id]).toBeUndefined()
    expect(result.nodeCount).toBeLessThan(Object.keys(doc.nodes).length)
  })

  test('packages rich-text spans/links, vector SVG, and large data-image classes under the tailwind host contract (#5907)', () => {
    const doc = blank('Rich Tailwind')
    const text = node('text', 0, 0, 240, 40)
    text.text = 'Hello link'
    text.fontSize = 16
    text.textRuns = [
      { start: 0, end: 5, underline: true, color: '#112233' },
      { start: 6, end: 10, link: 'https://example.com/a?x=1&y=2' },
    ]
    text.fills = [paint('#000000')]
    const vector = node('star', 0, 60, 100, 100)
    vector.fills = [paint('color(display-p3 1 0.4 0 0.5)')]
    vector.strokes = [stroke('#ff0000', 2)]
    const image = node('rectangle', 120, 0, 80, 60)
    const base64 = `iVBORw0KGgo=${'A'.repeat(5000)}`
    image.fills = [{ ...paint('#ffffff', 'image'), image: `data:image/png;base64,${base64}` }]
    doc.nodes = { [text.id]: text, [vector.id]: vector, [image.id]: image }
    doc.pages[0].children = [text.id, vector.id, image.id]
    const result = exportDesignTailwindHtml(doc)
    expect(result.html).toContain('<span')
    expect(result.html).toContain('<a ')
    expect(result.html).toContain('<svg')
    expect(result.html).toContain('href="https://example.com/a?x=1&amp;y=2"')
    expect(result.classesByNode[image.id].length).toBeGreaterThan(4096)
    expect(validateProductExport('tailwind-zip', tailwindExportZip(result))).toBeTruthy()
  })

  test('fixes grid/flex gap axes, transform origin, text shadows, slices, single-side and text strokes (#5911)', () => {
    const doc = blank('Tailwind layout fixes')
    const grid = node('frame', 0, 0, 200, 100)
    grid.layout = { ...defaultLayout(), mode: 'grid', columns: 2, gap: 10, lineGap: -12, padding: [0, 0, 0, 0] }
    const wrapped = node('frame', 0, 120, 200, 60)
    wrapped.layout = { ...defaultLayout(), mode: 'horizontal', gap: 12, lineGap: 0, wrap: true, padding: [0, 0, 0, 0] }
    const single = node('rectangle', 0, 200, 80, 40)
    single.fills = []
    single.strokes = [{ ...stroke('#123456', 0), sideWeights: [2, 0, 0, 0] }]
    const heading = node('text', 0, 250, 160, 30)
    heading.text = 'Shadow'
    heading.fills = [paint('#000000')]
    heading.effects = [{ id: 'ts', kind: 'shadow', visible: true, x: 1, y: 2, radius: 3, spread: 4, color: '#000000', opacity: 0.5, amount: 0 }]
    heading.strokes = [stroke('#ff0000', 2)]
    const rotated = node('rectangle', 0, 300, 40, 20)
    rotated.transform = [0, 1, -1, 0, 0, 0]
    const slice = node('slice', 0, 0, 100, 100)
    slice.name = 'SLICE_MARKER'
    const faded = node('rectangle', 0, 320, 80, 40)
    faded.sketchFade = {
      enabled: true, radial: false, from: [0, 0.5], to: [1, 0.5], ellipse: 0,
      stops: [{ position: 0, alpha: 1 }, { position: 0.5, alpha: 0.25 }, { position: 1, alpha: 0 }],
    }
    doc.nodes = {
      [grid.id]: grid, [wrapped.id]: wrapped, [single.id]: single, [heading.id]: heading,
      [rotated.id]: rotated, [slice.id]: slice, [faded.id]: faded,
    }
    doc.pages[0].children = [grid.id, wrapped.id, single.id, heading.id, rotated.id, slice.id, faded.id]
    const result = exportDesignTailwindHtml(doc)
    expect(result.classesByNode[grid.id]).toContain('gap-x-2.5')
    expect(result.classesByNode[grid.id]).toContain('gap-y-0')
    expect(result.classesByNode[grid.id]).not.toContain('gap-y-[-')
    expect(result.classesByNode[wrapped.id]).toContain('gap-x-3')
    expect(result.classesByNode[wrapped.id]).toContain('gap-y-0')
    expect(result.classesByNode[single.id]).toContain('border-t-[2px]')
    expect(result.classesByNode[single.id]).toContain('border-[#123456]')
    expect(result.classesByNode[heading.id]).toContain('[text-shadow:1px_2px_3px_rgba(0,0,0,0.5)]')
    expect(result.classesByNode[heading.id]).not.toContain('shadow-[')
    expect(result.classesByNode[heading.id]).toContain('[-webkit-text-stroke:2px_#ff0000]')
    expect(result.classesByNode[heading.id]).not.toContain('border-[2px]')
    expect(result.classesByNode[rotated.id]).toContain('origin-top-left')
    expect(result.classesByNode[slice.id]).toBeUndefined()
    expect(result.html).not.toContain('SLICE_MARKER')
    expect(result.classesByNode[faded.id]).toContain('rgba(0,0,0,1)_0%')
    expect(result.classesByNode[faded.id]).toContain('rgba(0,0,0,0)_100%')
    expect(result.classesByNode[faded.id]).not.toContain('rgba(0,0,0,0)_0%')
  })

  test('keeps negative wrapped-flex line gaps as overlapping space utilities (#5911)', () => {
    const doc = blank('Tailwind negative line gap')
    const wrapped = node('frame', 0, 0, 200, 60)
    wrapped.layout = { ...defaultLayout(), mode: 'horizontal', wrap: true, gap: 12, lineGap: -4, padding: [0, 0, 0, 0] }
    doc.nodes = { [wrapped.id]: wrapped }
    doc.pages[0].children = [wrapped.id]
    const result = exportDesignTailwindHtml(doc)
    expect(result.classesByNode[wrapped.id]).toContain('gap-x-3')
    expect(result.classesByNode[wrapped.id]).toContain('-space-y-[4px]')
    expect(result.classesByNode[wrapped.id]).not.toContain('gap-y-0')
  })

  test('preserves Display-P3, gradient interpolation/radial transform, clamps radii, and renders vectors once (#5908/#5910)', () => {
    const doc = blank('Tailwind fidelity')
    const p3 = node('rectangle', 0, 0, 100, 40)
    p3.fills = [{ ...paint('color(display-p3 1 0.4 0)'), opacity: 0.5 }]
    p3.effects = [{ id: 'p3-shadow', kind: 'shadow', visible: true, x: 0, y: 2, radius: 4, spread: 0, color: 'color(display-p3 1 0.4 0)', opacity: 0.5, amount: 0 }]
    p3.radii = [1e7, 0, 0, 1e7]
    const radial = node('rectangle', 0, 50, 100, 40)
    const radialPaint = paint('#ff0000', 'radial')
    radialPaint.transform = [1, 0, 0, 1, -0.25, 0.1]
    radialPaint.colorInterpolation = 'oklab'
    radialPaint.stops = [{ offset: 0, color: '#ff0000' }, { offset: 1, color: '#0000ff' }]
    radial.fills = [radialPaint]
    const angular = node('rectangle', 0, 100, 100, 40)
    const angularPaint = paint('#ff0000', 'angular')
    angularPaint.angle = 0
    angularPaint.colorInterpolation = 'oklch'
    angularPaint.stops = [{ offset: 0, color: '#ff0000' }, { offset: 1, color: '#0000ff' }]
    angular.fills = [angularPaint]
    const capsule = node('rectangle', 0, 150, 100, 40)
    capsule.radii = [1e7, 1e7, 1e7, 1e7]
    const line = node('line', 0, 200, 120, 0)
    line.fills = []
    line.strokes = [stroke('#ff0000', 4)]
    doc.nodes = {
      [p3.id]: p3, [radial.id]: radial, [angular.id]: angular, [capsule.id]: capsule, [line.id]: line,
    }
    doc.pages[0].children = [p3.id, radial.id, angular.id, capsule.id, line.id]
    const result = exportDesignTailwindHtml(doc)
    expect(result.classesByNode[p3.id]).toContain('bg-[color(display-p3_1_0.4_0_/_0.5)]')
    expect(result.classesByNode[p3.id]).toContain('color(display-p3_1_0.4_0_/_0.5)')
    expect(result.classesByNode[p3.id]).not.toContain('rgb(')
    expect(result.classesByNode[p3.id]).toContain('rounded-tl-[20px]')
    expect(result.classesByNode[p3.id]).not.toContain('10000000')
    expect(result.classesByNode[radial.id]).toContain('radial-gradient(ellipse_50%_50%_at_25%_60%_in_oklab')
    expect(result.classesByNode[angular.id]).toContain('conic-gradient(from_90deg_in_oklch')
    expect(result.classesByNode[capsule.id]).toContain('rounded-full')
    // The vector host does not duplicate box fill/border classes and the
    // fallback fill for an unfilled Line is none, not currentColor.
    expect(result.classesByNode[line.id]).toContain('w-[128px]')
    expect(result.classesByNode[line.id]).toContain('h-[8px]')
    expect(result.classesByNode[line.id]).not.toContain('bg-')
    expect(result.classesByNode[line.id]).not.toContain('border-')
    expect(result.html).toContain('viewBox="-4 -4 128 8"')
    expect(result.html).toContain('fill="none"')

    const leafDoc = blank('Leaf vector')
    const leaf = node('polygon', 0, 0, 60, 60)
    leaf.fills = []
    leaf.strokes = [stroke('#ff0000', 2)]
    leafDoc.nodes = { [leaf.id]: leaf }
    leafDoc.pages[0].children = [leaf.id]
    const leafResult = exportDesignTailwindHtml(leafDoc)
    expect(leafResult.classesByNode[leaf.id]).toContain('relative')
    expect(leafResult.classesByNode[leaf.id]).not.toContain('bg-')
    expect(leafResult.classesByNode[leaf.id]).not.toContain('border-')
    expect(leafResult.html).toContain('fill="none"')
  })

  test('keeps relative context for auto-layout absolute children, pads vertical lines, and preserves boolean fill rules (#5908)', () => {
    const doc = blank('Tailwind containment')
    const row = node('frame', 0, 0, 200, 120)
    row.layout = { ...defaultLayout(), mode: 'horizontal', gap: 8, padding: [0, 0, 0, 0] }
    const absolute = node('rectangle', 10, 20, 40, 30)
    absolute.sizing = { ...defaultSizing(), absolute: true }
    const flowVector = node('star', 0, 0, 40, 40)
    flowVector.fills = [paint('#ff0000')]
    flowVector.strokes = [stroke('#0000ff', 2)]
    row.children = [absolute.id, flowVector.id]
    doc.nodes = { [row.id]: row, [absolute.id]: absolute, [flowVector.id]: flowVector }
    doc.pages[0].children = [row.id]
    const rowResult = exportDesignTailwindHtml(doc)
    expect(rowResult.classesByNode[row.id]).toContain('relative')
    expect(rowResult.classesByNode[flowVector.id]).toContain('relative')
    expect(rowResult.classesByNode[flowVector.id]).not.toContain('bg-')
    expect(rowResult.classesByNode[flowVector.id]).not.toContain('border-')

    const shapeDoc = blank('Tailwind vector shapes')
    const vertical = node('line', 10, 20, 0, 80)
    vertical.fills = []
    vertical.strokes = [stroke('#ff0000', 6)]
    const boolean = node('vector', 0, 0, 100, 100)
    boolean.booleanOperation = 'subtract'
    boolean.network = pathNetwork('M0 0 H100 V100 H0 Z M25 25 H75 V75 H25 Z')
    boolean.network.fillRule = 'evenodd'
    boolean.fills = [paint('#ff0000')]
    boolean.strokes = []
    const operand = node('rectangle', 0, 0, 50, 50)
    operand.name = 'BOOLEAN_OPERAND_SHOULD_NOT_RENDER'
    boolean.children = [operand.id]
    shapeDoc.nodes = { [vertical.id]: vertical, [boolean.id]: boolean, [operand.id]: operand }
    shapeDoc.pages[0].children = [vertical.id, boolean.id]
    const shapeResult = exportDesignTailwindHtml(shapeDoc)
    expect(shapeResult.classesByNode[vertical.id]).toContain('w-[12px]')
    expect(shapeResult.classesByNode[vertical.id]).toContain('h-[92px]')
    expect(shapeResult.html).toContain('viewBox="-6 -6 12 92"')
    expect(shapeResult.html).not.toContain('BOOLEAN_OPERAND_SHOULD_NOT_RENDER')
    const booleanHtml = shapeResult.html.slice(shapeResult.html.lastIndexOf('<section'))
    expect(booleanHtml.match(/<path/g)).toHaveLength(1)
    expect(booleanHtml).toContain('fill-rule="evenodd"')
  })

  test('sanitizes WEB code syntax, respects bound paint visibility/opacity, and decorates only fully covered text (#5909)', () => {
    const doc = blank('Tailwind bindings')
    doc.schemaVersion = 6
    const system = emptySystem()
    system.collections.theme = { name: 'Theme', modes: ['Light', 'Dark'], defaultMode: 'Light' }
    system.variables.brand = {
      name: 'Brand', kind: 'color', collection: 'theme',
      codeSyntax: { WEB: 'var(--brand, #fff)' },
      values: { Light: '#123456', Dark: '#654321' },
    }
    system.variables.unsafe = {
      name: 'Unsafe', kind: 'color', collection: 'theme',
      codeSyntax: { WEB: 'var(--brand);background:url(https://example.invalid)<script>' },
      values: { Light: '#123456' },
    }
    doc.designSystem = system
    const bound = node('rectangle', 0, 0, 80, 40)
    bound.fills = [{ ...paint('#123456'), opacity: 0.5 }]
    bound.bindings = { 'fills.0.color': 'brand' }
    bound.strokes = [{ ...stroke('#123456', 2) }]
    bound.strokes[0].paint = { ...bound.strokes[0].paint, opacity: 0.5 }
    bound.bindings['strokes.0.paint.color'] = 'brand'
    const hidden = node('rectangle', 100, 0, 80, 40)
    hidden.fills = [{ ...paint('#123456'), visible: false }]
    hidden.bindings = { 'fills.0.color': 'brand' }
    const unsafe = node('rectangle', 200, 0, 80, 40)
    unsafe.fills = [paint('#123456')]
    unsafe.bindings = { 'fills.0.color': 'unsafe' }
    const partial = node('text', 0, 60, 160, 24)
    partial.text = 'hello world'
    partial.textRuns = [{ start: 0, end: 5, underline: true }]
    const full = node('text', 0, 90, 160, 24)
    full.text = 'all underlined'
    full.textRuns = [{ start: 0, end: full.text.length, underline: true }]
    doc.nodes = { [bound.id]: bound, [hidden.id]: hidden, [unsafe.id]: unsafe, [partial.id]: partial, [full.id]: full }
    doc.pages[0].children = Object.keys(doc.nodes)
    const result = exportDesignTailwindHtml(doc)
    expect(result.classesByNode[bound.id]).toContain('bg-[color:var(--brand,_#fff)]/50')
    expect(result.classesByNode[bound.id]).toContain('border-[color:var(--brand,_#fff)]/50')
    expect(result.classesByNode[hidden.id]).not.toContain('bg-[color:var')
    expect(result.classesByNode[unsafe.id]).not.toContain('url(')
    expect(result.classesByNode[unsafe.id]).not.toContain('<')
    expect(result.classesByNode[partial.id]).not.toContain('underline')
    expect(result.classesByNode[full.id]).toContain('underline')
    expect(twTextDecoration(partial)).toEqual({ underline: false, lineThrough: false })
    expect(twTextDecoration(full)).toEqual({ underline: true, lineThrough: false })
  })
})
