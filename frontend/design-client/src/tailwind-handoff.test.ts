import { afterEach, describe, expect, test, vi } from 'vitest'
import { unzipSync, strFromU8 } from 'fflate'
import { blank, defaultLayout, defaultSizing, node, paint, stroke } from './model'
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
})
