import { afterEach, describe, expect, it } from 'vitest'
import { Editor } from '../../engine'
import { VectorEngine } from '../../generated/design-kernel/design_kernel'
import { decodeDocumentBinary, encodeDocumentBinary } from '../../kernel/binfmt'
import { blank, node, paint, type DesignDocument } from '../../model'
import { openPlugin, parsePluginManifest, type PluginBundle } from './index'

const editors: Editor[] = []
afterEach(() => { for (const editor of editors.splice(0)) editor.dispose() })

function makeEditor(document: DesignDocument = blank('Figma isMask')) {
  const editor = new Editor(document)
  editors.push(editor)
  return editor
}

function bundle(main: string, editorType: ['figma'] | ['dev'] = ['figma']): PluginBundle {
  return {
    manifest: parsePluginManifest({
      name: 'Figma isMask regression', id: 'local.test.figma.ismask', api: '1.0.0', main: 'code.js',
      editorType, ...(editorType[0] === 'dev' ? { capabilities: ['inspect'] } : {}), networkAccess: { allowedDomains: ['none'] },
    }),
    main,
    ui: null,
  }
}

function roundtrip(document: DesignDocument): DesignDocument {
  return decodeDocumentBinary(encodeDocumentBinary(document)) as DesignDocument
}

function render(document: DesignDocument, width = 80, height = 80) {
  const engine = new VectorEngine()
  try {
    engine.load_document(JSON.stringify(document))
    return engine.render_rgba(JSON.stringify({
      pageId: document.pages[0].id, width, height, view: { x: 0, y: 0, zoom: 1 },
      transparent: true, rasterProfile: 'figma', grid: false,
    }))
  } finally {
    engine.free()
  }
}

function pixel(rgba: Uint8Array, width: number, x: number, y: number) {
  return Array.from(rgba.slice((y * width + x) * 4, (y * width + x) * 4 + 4))
}

function maskGroupFlow(selectCode: string) {
  return `
    const selection = figma.currentPage.selection.slice()
    if (!selection.length) throw new Error('empty selection')
    const parent = selection[0].parent
    if (!selection.every(layer => layer.parent.id === parent.id)) throw new Error('not siblings')
    const nodes = selection.map(layer => ({ layer, index: parent.children.indexOf(layer) }))
      .sort((a, b) => a.index - b.index).map(entry => entry.layer)
    const bottomMost = nodes[0]
    const topMost = nodes[nodes.length - 1]
    const mask = figma.createRectangle()
    parent.insertChild(parent.children.indexOf(bottomMost), mask)
    mask.name = 'Mask'
    const bounds = nodes.map(layer => layer.absoluteBoundingBox)
    const minX = Math.min(...bounds.map(b => b.x)), minY = Math.min(...bounds.map(b => b.y))
    const maxX = Math.max(...bounds.map(b => b.x + b.width)), maxY = Math.max(...bounds.map(b => b.y + b.height))
    mask.x = minX
    mask.y = minY
    mask.resize(maxX - minX, maxY - minY)
    mask.isMask = true
    mask.fills = [{ type: 'SOLID', color: { r: 1, g: 1, b: 1 } }]
    const group = figma.group([...nodes, mask], parent, parent.children.indexOf(topMost))
    group.name = 'Mask Group'
    figma.currentPage.selection = [mask]
    figma.closePlugin(JSON.stringify({
      maskId: mask.id, groupId: group.id, children: group.children.map(child => child.id),
      maskIsMask: mask.isMask, maskType: mask.maskType,
      selected: figma.currentPage.selection.map(child => child.id),
    }))
  `
}

describe('Figma plugin isMask contract (#4483)', () => {
  it('groups a mask created by the Draw Mask Under Selection flow for single and reversed two-layer selections', async () => {
    const cases: Array<{ name: string; layers: Array<{ x: number; y: number; width: number; height: number; color: string }>; selection: number[] }> = [
      { name: 'single rectangle', layers: [{ x: 12, y: 14, width: 36, height: 28, color: '#3366ff' }], selection: [0] },
      {
        name: 'two rectangles selected in reverse order',
        layers: [
          { x: 8, y: 10, width: 32, height: 30, color: '#22aa66' },
          { x: 24, y: 22, width: 36, height: 36, color: '#dd3355' },
        ],
        selection: [1, 0],
      },
    ]
    for (const item of cases) {
      const document = blank(`Draw mask under selection: ${item.name}`)
      const layers = item.layers.map((spec, index) => {
        const layer = node('rectangle', spec.x, spec.y, spec.width, spec.height)
        layer.name = `Layer ${index}`
        layer.fills = [paint(spec.color)]
        return layer
      })
      for (const layer of layers) document.nodes[layer.id] = layer
      document.pages[0].children = layers.map(layer => layer.id)
      const editor = makeEditor(document)
      editor.select(item.selection.map(index => layers[index].id))
      const before = encodeDocumentBinary(editor.authoredDocument)
      const beforePixels = render(editor.authoredDocument)
      const run = await openPlugin(editor, bundle(maskGroupFlow(item.name)))
      try {
        const result = JSON.parse(run.closeMessage!) as {
          maskId: string; groupId: string; children: string[]; maskIsMask: boolean; maskType: string; selected: string[]
        }
        const after = roundtrip(editor.authoredDocument)
        const group = after.nodes[result.groupId]
        expect(group.kind, item.name).toBe('group')
        expect(group.name).toBe('Mask Group')
        // Storage order is back-to-front: the mask sits below the selected layers and clips them.
        expect(group.children.slice(1), item.name).toEqual(layers.map(layer => layer.id))
        expect(group.children[0]).toBe(result.maskId)
        expect(result.maskIsMask).toBe(true)
        expect(result.maskType).toBe('ALPHA')
        expect(result.selected).toEqual([result.maskId])
        expect(after.nodes[result.maskId]).toMatchObject({
          mask: true, maskType: 'alpha', kind: 'rectangle', fills: [{ kind: 'solid', color: '#ffffff' }],
        })
        expect(after.schemaVersion).toBeGreaterThanOrEqual(4)
        const afterPixels = render(after)
        expect(afterPixels, item.name).toEqual(render(editor.authoredDocument))
        // The white mask itself is not painted over content.
        expect(Array.from(afterPixels)).not.toEqual(Array.from(render(blank('empty'))))
        expect(pixel(afterPixels, 80, item.layers[0].x + 4, item.layers[0].y + 4).slice(0, 3)).not.toEqual([255, 255, 255])
        if (item.layers.length === 1) expect(afterPixels).toEqual(beforePixels)

        editor.undo()
        expect(encodeDocumentBinary(editor.authoredDocument)).toEqual(before)
        expect(editor.canUndo).toBe(false)
      } finally {
        run.close()
      }
    }
  })

  it('clips rendered pixels, reads back after FD cold reopen, and undoes once', async () => {
    const document = blank('isMask pixels')
    const mask = node('rectangle', 20, 20, 20, 20)
    mask.name = 'Mask'
    mask.fills = [paint('#ffffff')]
    const content = node('rectangle', 10, 10, 40, 40)
    content.name = 'Content'
    content.fills = [paint('#0044ff')]
    document.nodes = { [mask.id]: mask, [content.id]: content }
    document.pages[0].children = [mask.id, content.id]
    const editor = makeEditor(document)
    const before = encodeDocumentBinary(editor.authoredDocument)
    expect(pixel(render(editor.authoredDocument), 80, 12, 12)).toEqual([0, 68, 255, 255])

    const run = await openPlugin(editor, bundle(`
      const mask = figma.getNodeById(${JSON.stringify(mask.id)})
      const before = { isMask: mask.isMask, maskType: mask.maskType }
      mask.isMask = true
      figma.closePlugin(JSON.stringify({ before, after: { isMask: mask.isMask, maskType: mask.maskType } }))
    `))
    try {
      const report = JSON.parse(run.closeMessage!) as {
        before: { isMask: boolean; maskType: string }
        after: { isMask: boolean; maskType: string }
      }
      expect(report).toEqual({
        before: { isMask: false, maskType: 'ALPHA' },
        after: { isMask: true, maskType: 'ALPHA' },
      })
      const after = roundtrip(editor.authoredDocument)
      expect(after.nodes[mask.id]).toMatchObject({ mask: true, maskType: 'alpha' })
      expect(after.schemaVersion).toBeGreaterThanOrEqual(4)
      const pixels = render(editor.authoredDocument)
      expect(pixel(pixels, 80, 25, 25)).toEqual([0, 68, 255, 255])
      expect(pixel(pixels, 80, 12, 12)).toEqual([0, 0, 0, 0])
      expect(pixel(pixels, 80, 45, 45)).toEqual([0, 0, 0, 0])
      expect(render(after)).toEqual(pixels)

      const cold = makeEditor(after)
      const coldRun = await openPlugin(cold, bundle(`
        const mask = figma.getNodeById(${JSON.stringify(mask.id)})
        figma.closePlugin(JSON.stringify({ isMask: mask.isMask, maskType: mask.maskType, hasMask: 'isMask' in mask }))
      `))
      try {
        expect(JSON.parse(coldRun.closeMessage!)).toEqual({ isMask: true, maskType: 'ALPHA', hasMask: true })
      } finally { coldRun.close() }

      editor.undo()
      expect(encodeDocumentBinary(editor.authoredDocument)).toEqual(before)
      expect(editor.canUndo).toBe(false)
      expect(render(editor.authoredDocument)).toEqual(render(roundtrip(editor.authoredDocument)))
    } finally {
      run.close()
    }
  })

  it('keeps maskType independent from isMask, supports all MaskType values, and disables clipping when isMask is false', async () => {
    const document = blank('Mask type toggle')
    const rect = node('rectangle', 10, 10, 20, 20)
    const content = node('rectangle', 0, 0, 40, 40)
    content.fills = [paint('#00aa44')]
    document.nodes = { [rect.id]: rect, [content.id]: content }
    document.pages[0].children = [rect.id, content.id]
    const editor = makeEditor(document)
    const before = encodeDocumentBinary(editor.authoredDocument)

    const run = await openPlugin(editor, bundle(`
      const rect = figma.getNodeById(${JSON.stringify(rect.id)})
      const snapshot = () => ({ isMask: rect.isMask, maskType: rect.maskType })
      const steps = [snapshot()]
      rect.maskType = 'LUMINANCE'
      steps.push(snapshot())
      rect.isMask = true
      steps.push(snapshot())
      rect.maskType = 'VECTOR'
      steps.push(snapshot())
      rect.isMask = false
      steps.push(snapshot())
      rect.maskType = 'ALPHA'
      steps.push(snapshot())
      figma.closePlugin(JSON.stringify({
        hasIsMask: 'isMask' in rect, hasMaskType: 'maskType' in rect, steps,
      }))
    `))
    try {
      const report = JSON.parse(run.closeMessage!) as {
        hasIsMask: boolean; hasMaskType: boolean; steps: Array<{ isMask: boolean; maskType: string }>
      }
      expect(report.hasIsMask).toBe(true)
      expect(report.hasMaskType).toBe(true)
      expect(report.steps).toEqual([
        { isMask: false, maskType: 'ALPHA' },
        { isMask: false, maskType: 'LUMINANCE' },
        { isMask: true, maskType: 'LUMINANCE' },
        { isMask: true, maskType: 'VECTOR' },
        { isMask: false, maskType: 'VECTOR' },
        { isMask: false, maskType: 'ALPHA' },
      ])
      const after = roundtrip(editor.authoredDocument)
      expect(after.nodes[rect.id]).toMatchObject({ mask: false, maskType: 'alpha' })
      expect(pixel(render(after), 80, 30, 30)).toEqual([0, 170, 68, 255])
      expect(pixel(render(after), 80, 2, 2)).toEqual([0, 170, 68, 255])
      editor.undo()
      expect(encodeDocumentBinary(editor.authoredDocument)).toEqual(before)
    } finally {
      run.close()
    }

    const clippingRun = await openPlugin(editor, bundle(`
      const rect = figma.getNodeById(${JSON.stringify(rect.id)})
      rect.isMask = true
      rect.maskType = 'ALPHA'
      figma.closePlugin()
    `))
    try {
      const after = editor.authoredDocument
      expect(after.nodes[rect.id]).toMatchObject({ mask: true, maskType: 'alpha' })
      expect(pixel(render(after), 80, 15, 15)).toEqual([0, 170, 68, 255])
      expect(pixel(render(after), 80, 32, 32)).toEqual([0, 0, 0, 0])
    } finally {
      clippingRun.close()
    }
  })

  it('exposes membership only on Figma BlendMixin node kinds and fails closed on invalid values or unsupported kinds', async () => {
    const document = blank('Mask contract errors')
    document.schemaVersion = 10
    const rectangle = node('rectangle', 0, 0, 20, 20)
    const frame = node('frame', 30, 0, 20, 20)
    const slice = node('slice', 60, 0, 20, 20)
    const section = node('section', 90, 0, 20, 20)
    for (const layer of [rectangle, frame, slice, section]) document.nodes[layer.id] = layer
    document.pages[0].children = [rectangle.id, frame.id, slice.id, section.id]
    const editor = makeEditor(document)
    const before = encodeDocumentBinary(editor.authoredDocument)

    const reports: unknown[] = []
    const run = await openPlugin(editor, bundle(`
      const rect = figma.getNodeById(${JSON.stringify(rectangle.id)})
      const frame = figma.getNodeById(${JSON.stringify(frame.id)})
      const slice = figma.getNodeById(${JSON.stringify(slice.id)})
      const section = figma.getNodeById(${JSON.stringify(section.id)})
      const membership = {
        rect: ['isMask' in rect, 'maskType' in rect, rect.isMask, rect.maskType],
        frame: ['isMask' in frame, 'maskType' in frame],
        slice: ['isMask' in slice, 'maskType' in slice, slice.isMask, slice.maskType],
        section: ['isMask' in section, 'maskType' in section, section.isMask, section.maskType],
        page: ['isMask' in figma.currentPage, 'maskType' in figma.currentPage],
      }
      const errors = {}
      const capture = (key, fn) => { try { fn(); errors[key] = null } catch (error) { errors[key] = String(error.message) } }
      capture('sliceMask', () => { slice.isMask = true })
      capture('sliceType', () => { slice.maskType = 'ALPHA' })
      capture('sectionMask', () => { section.isMask = true })
      capture('badMaskValue', () => { rect.isMask = 'true' })
      capture('badMaskType', () => { rect.maskType = 'BOGUS' })
      capture('lowercaseMaskType', () => { rect.maskType = 'alpha' })
      // Caught invalid writes must not poison the queue or discard valid later writes.
      rect.isMask = true
      frame.maskType = 'VECTOR'
      figma.ui.postMessage({ membership, errors })
      figma.closePlugin()
    `), { onPostMessage: message => reports.push(message) })
    try {
      const report = reports[0] as {
        membership: Record<string, unknown[]>
        errors: Record<string, string | null>
      }
      expect(report.membership).toEqual({
        rect: [true, true, false, 'ALPHA'],
        frame: [true, true],
        slice: [false, false, null, null],
        section: [false, false, null, null],
        page: [false, false],
      })
      expect(report.errors.sliceMask).toContain('invalid_kind')
      expect(report.errors.sliceType).toContain('invalid_kind')
      expect(report.errors.sectionMask).toContain('invalid_kind')
      expect(report.errors.badMaskValue).toContain('invalid_value')
      expect(report.errors.badMaskType).toContain('invalid_value')
      expect(report.errors.lowercaseMaskType).toContain('invalid_value')
      const after = roundtrip(editor.authoredDocument)
      expect(after.nodes[rectangle.id]).toMatchObject({ mask: true, maskType: 'alpha' })
      expect(after.nodes[frame.id]).toMatchObject({ mask: false, maskType: 'outline' })
      expect(after.nodes[slice.id].mask).toBe(false)
      expect(after.nodes[section.id].mask).toBe(false)
      editor.undo()
      expect(encodeDocumentBinary(editor.authoredDocument)).toEqual(before)
      expect(editor.canUndo).toBe(false)
    } finally {
      run.close()
    }

    // An uncaught failure atomically discards the whole turn.
    const undoneVersion = editor.state.version
    await expect(openPlugin(editor, bundle(`
      const rect = figma.getNodeById(${JSON.stringify(rectangle.id)})
      const slice = figma.getNodeById(${JSON.stringify(slice.id)})
      rect.isMask = true
      rect.name = 'Must roll back'
      slice.isMask = true
    `))).rejects.toMatchObject({ code: 'invalid_kind' })
    expect(encodeDocumentBinary(editor.authoredDocument)).toEqual(before)
    expect(editor.canUndo).toBe(false)
    expect(editor.state.version).toBe(undoneVersion)
  })

  it('honors locked nodes, read-only mutation restrictions, and Dev inspection write denial', async () => {
    const document = blank('Mask write permissions')
    const locked = node('rectangle', 0, 0, 20, 20)
    locked.locked = true
    const open = node('rectangle', 30, 0, 20, 20)
    document.nodes = { [locked.id]: locked, [open.id]: open }
    document.pages[0].children = [locked.id, open.id]
    const editor = makeEditor(document)
    const before = encodeDocumentBinary(editor.authoredDocument)
    const version = editor.state.version

    await expect(openPlugin(editor, bundle(`
      figma.getNodeById(${JSON.stringify(locked.id)}).isMask = true
    `))).rejects.toMatchObject({ code: 'locked_node' })
    expect(encodeDocumentBinary(editor.authoredDocument)).toEqual(before)
    expect(editor.state.version).toBe(version)
    expect(editor.canUndo).toBe(false)

    editor.setMutationRestriction('This document is read-only')
    try {
      await expect(openPlugin(editor, bundle(`
        figma.getNodeById(${JSON.stringify(open.id)}).isMask = true
      `))).rejects.toMatchObject({ code: 'commit_failed' })
    } finally {
      editor.setMutationRestriction(undefined)
    }
    expect(encodeDocumentBinary(editor.authoredDocument)).toEqual(before)
    expect(editor.canUndo).toBe(false)

    // Dev inspection cannot edit, even through a valid mask-capable rectangle.
    await expect(openPlugin(editor, bundle(`
      figma.getNodeById(${JSON.stringify(open.id)}).isMask = true
    `, ['dev']), { mode: 'inspect' })).rejects.toMatchObject({ code: 'permission_denied' })
    expect(encodeDocumentBinary(editor.authoredDocument)).toEqual(before)
    expect(editor.canUndo).toBe(false)
  })

  it('supports isMask membership on every mask-capable Figma kind created by plugins', async () => {
    const editor = makeEditor(blank('Mask capable kinds'))
    const run = await openPlugin(editor, bundle(`
      const supported = [
        figma.createRectangle(), figma.createEllipse(), figma.createFrame(), figma.createPolygon(),
        figma.createStar(), figma.createLine(), figma.createVector(), figma.createText(), figma.createComponent(),
      ]
      const pairA = figma.createRectangle(), pairB = figma.createEllipse()
      const group = figma.group([pairA, pairB], figma.currentPage)
      supported.push(group)
      for (const layer of supported) {
        if (!('isMask' in layer) || !('maskType' in layer)) throw new Error('missing mixin on ' + layer.type)
        if (layer.isMask !== false || layer.maskType !== 'ALPHA') throw new Error('bad defaults on ' + layer.type)
        layer.isMask = true
        if (layer.isMask !== true) throw new Error('write failed on ' + layer.type)
      }
      figma.closePlugin(JSON.stringify({ count: supported.length, masks: supported.map(layer => layer.isMask) }))
    `))
    try {
      expect(JSON.parse(run.closeMessage!)).toEqual({ count: 10, masks: Array(10).fill(true) })
      const after = roundtrip(editor.authoredDocument)
      expect(Object.values(after.nodes).filter(layer => layer.mask).length).toBeGreaterThanOrEqual(10)
    } finally {
      run.close()
    }
  })
})
