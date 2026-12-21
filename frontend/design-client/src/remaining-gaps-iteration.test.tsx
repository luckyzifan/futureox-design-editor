import { describe, expect, it, vi } from 'vitest'

const { ensureDom } = vi.hoisted(() => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { JSDOM } = require('jsdom') as { JSDOM: new (html: string, opts?: { url?: string }) => { window: Record<string, any> } }
  const dom = new JSDOM('<!doctype html><html><body></body></html>', { url: 'https://design.invalid/' })
  for (const key of [
    'window',
    'document',
    'navigator',
    'HTMLElement',
    'HTMLInputElement',
    'HTMLSelectElement',
    'HTMLButtonElement',
    'SVGElement',
    'Node',
    'Event',
    'MouseEvent',
    'PointerEvent',
    'KeyboardEvent',
  ]) {
    const val = key === 'window' ? dom.window : dom.window[key] ?? dom.window.MouseEvent
    if (val) Object.defineProperty(globalThis, key, { value: val, configurable: true, writable: true })
  }
  ;(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true
  return { ensureDom: () => dom }
})

import { act, useSyncExternalStore } from 'react'
import { createRoot } from 'react-dom/client'
import { strToU8, zipSync } from 'fflate'
import { export_sketch_json, validate_document_json } from './generated/design-kernel/design_kernel'
import { Editor } from './engine'
import { dispatchEditorCommand } from './editor-commands'
import { defaultBrush, freehandNode, PencilInput } from './freehand'
import { kernelSvgPaths } from './kernel/picking'
import { MeshGradientEditor } from './MeshGradientEditor'
import { resizeMeshGradient } from './mesh-gradient'
import { defaultColorSettings } from './color'
import { blank, defaultMeshGradient, node, paint, validateDocument, type DesignNode } from './model'
import { pathNetwork } from './path-network'
import { PendingEditContext } from './pending-edit-context'
import { openPlugin, pluginBundleFromZip } from './plugins/rich-host'
import { RepeatPanel } from './RepeatPanel'
import { VectorBrushPanel } from './VectorBrushPanel'

ensureDom()

describe('Remaining Figma/Sketch Feature Gaps Iteration', () => {
  it('#4485 color-managed mesh resize keeps inserted vertices picker-editable', async () => {
    const { parsePickerColor } = await import('./color-field')
    const mesh = defaultMeshGradient(3, 3)
    mesh.points = mesh.points.map((point, index) => ({ ...point, color: index % 2 === 0 ? '#ff0000' : '#0000ff' }))
    const resized = resizeMeshGradient(mesh, 4, 3, defaultColorSettings())
    expect(resized.points).toHaveLength(12)
    const inserted = resized.points.filter((point, index) => {
      const row = Math.floor(index / 3)
      return row === 1 || row === 2
    })
    expect(inserted).toHaveLength(6)
    for (const point of inserted) {
      expect(point.color).not.toContain('srgb-linear')
      expect(parsePickerColor(point.color)).not.toBeNull()
      expect(parsePickerColor(point.color)?.editable).toBe(true)
    }
  })

  it('resizes an authored warped HDR mesh with the document color space', () => {
    const mesh = defaultMeshGradient(2, 2)
    mesh.points[0] = { x: -0.1, y: 0.2, color: 'color(srgb-linear 2 1 0.25)', opacity: 0.75 }
    mesh.points[1] = { ...mesh.points[0], x: 0.9, y: 0.4 }
    const resized = resizeMeshGradient(mesh, 3, 3, defaultColorSettings())
    expect(resized.points[0]).toEqual(mesh.points[0])
    expect(resized.points[2]).toEqual(mesh.points[1])
    expect(resized.points[1]).toMatchObject({ color: 'color(srgb-linear 2 1 0.25)', opacity: 0.75 })
    expect(resized.points[1].x).toBeCloseTo(0.4)
    expect(resized.points[1].y).toBeCloseTo(0.3)
  })

  it('supports interactive 2D Mesh Gradient vertex editing, schema 38 admission, .fig export, and undo/redo', async () => {
    const doc = blank()
    const card = node('rectangle', 20, 20, 200, 140)
    card.name = 'Mesh Hero'
    card.fills = [paint('#4f46e5', 'mesh')]
    doc.nodes[card.id] = card
    doc.pages[0].children = [card.id]
    doc.schemaVersion = 38

    const editor = new Editor(doc)
    const host = document.createElement('div')
    document.body.appendChild(host)
    const root = createRoot(host)

    function Harness() {
      const snap = useSyncExternalStore(editor.subscribe, editor.snapshot)
      const current = snap.doc.nodes[card.id].fills[0]
      return (
        <PendingEditContext.Provider value={editor}>
          <MeshGradientEditor
            mesh={current.mesh ?? defaultMeshGradient()}
            onChange={mesh =>
              editor.updateProperties(
                [card.id],
                n => {
                  n.fills[0] = { ...n.fills[0], kind: 'mesh', mesh }
                },
                '编辑网格渐变',
              )
            }
          />
        </PendingEditContext.Provider>
      )
    }

    try {
      await act(async () => {
        root.render(<Harness />)
      })
      const pad = host.querySelector('[data-testid="mesh-gradient-pad"]') as HTMLDivElement
      expect(pad).toBeTruthy()
      vi.spyOn(pad, 'getBoundingClientRect').mockReturnValue({
        x: 0,
        y: 0,
        left: 0,
        top: 0,
        right: 200,
        bottom: 100,
        width: 200,
        height: 100,
        toJSON: () => ({}),
      } as DOMRect)

      // Drag center vertex (index 4 in 3x3 grid) to (140, 30) => (0.7, 0.3)
      const centerHandle = host.querySelector('[data-mesh-point="4"]') as HTMLButtonElement
      expect(centerHandle).toBeTruthy()
      await act(async () => {
        centerHandle.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, pointerId: 1, clientX: 100, clientY: 50 }))
        pad.dispatchEvent(new PointerEvent('pointermove', { bubbles: true, pointerId: 1, clientX: 140, clientY: 30 }))
        pad.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, pointerId: 1, clientX: 140, clientY: 30 }))
      })

      const updatedMesh = editor.state.doc.nodes[card.id].fills[0].mesh!
      expect(updatedMesh.points[4].x).toBeCloseTo(0.7, 2)
      expect(updatedMesh.points[4].y).toBeCloseTo(0.3, 2)
      expect(validateDocument(editor.state.doc)).toBeTruthy()
      expect(() => validate_document_json(JSON.stringify(editor.state.doc))).not.toThrow()

      // Export document with Mesh Gradient directly to .sketch archive
      const sketchBytes = export_sketch_json(JSON.stringify(editor.state.doc))
      expect(sketchBytes.byteLength).toBeGreaterThan(200)

      // Undo restores vertex back to (0.5, 0.5)
      await act(async () => {
        editor.undo()
      })
      expect(editor.state.doc.nodes[card.id].fills[0].mesh!.points[4].x).toBeCloseTo(0.5, 2)
    } finally {
      await act(async () => root.unmount())
      host.remove()
      editor.dispose()
    }
  })

  it('bakes non-destructive nested Repeat into standalone editable layers with atomic undo and .sketch export', async () => {
    const doc = blank()
    doc.schemaVersion = 15
    const petal = node('rectangle', 10, 10, 24, 12)
    petal.name = 'Petal'
    petal.repeat = {
      count: 4,
      translation: { x: 32, y: 0 },
      pivot: { x: 10, y: 10 },
      rotation: 0,
      scale: { x: 1, y: 1 },
    }
    doc.nodes[petal.id] = petal
    doc.pages[0].children = [petal.id]

    const editor = new Editor(doc)
    editor.select([petal.id])
    const host = document.createElement('div')
    document.body.appendChild(host)
    const root = createRoot(host)

    function Panel() {
      const snap = useSyncExternalStore(editor.subscribe, editor.snapshot)
      const current = snap.doc.nodes[snap.selection[0]]
      if (!current) return null
      return (
        <PendingEditContext.Provider value={editor}>
          <RepeatPanel editor={editor} node={current} />
        </PendingEditContext.Provider>
      )
    }

    try {
      await act(async () => {
        root.render(<Panel />)
      })
      const bakeBtn = host.querySelector('[data-testid="bake-repeat-button"]') as HTMLButtonElement
      expect(bakeBtn?.textContent).toContain('烘焙为独立图层')
      await act(async () => {
        bakeBtn.click()
      })

      const bakedGroupId = editor.state.doc.pages[0].children[0]
      const bakedGroup = editor.state.doc.nodes[bakedGroupId]
      expect(bakedGroup.kind).toBe('group')
      expect(bakedGroup.children).toHaveLength(4)
      expect(bakedGroup.children.every(cid => editor.state.doc.nodes[cid].repeat === undefined)).toBe(true)
      expect(bakedGroup.transform[4]).toBeCloseTo(10, 5)
      expect(editor.state.doc.nodes[bakedGroup.children[0]].transform[4]).toBeCloseTo(0, 5)
      expect(editor.state.doc.nodes[bakedGroup.children[3]].transform[4]).toBeCloseTo(32 * 3, 5)

      // Once baked, .sketch export succeeds!
      const sketchBytes = export_sketch_json(JSON.stringify(editor.state.doc))
      expect(sketchBytes.byteLength).toBeGreaterThan(200)

      // Single undo restores the original non-destructive repeat node!
      await act(async () => {
        editor.undo()
      })
      expect(editor.state.doc.pages[0].children).toEqual([petal.id])
      expect(editor.state.doc.nodes[petal.id].repeat?.count).toBe(4)

      // Also verify editor command 'bake-repeat'
      await act(async () => {
        editor.select([petal.id])
        await dispatchEditorCommand(editor, 'bake-repeat')
      })
      expect(editor.state.doc.nodes[editor.state.doc.pages[0].children[0]].children).toHaveLength(4)
    } finally {
      await act(async () => root.unmount())
      host.remove()
      editor.dispose()
    }
  })

  it('extracts multi-color holed compound brush sources from groups and captures stylus tilt on freehand brush strokes', async () => {
    const doc = blank()
    doc.schemaVersion = 38
    const guide = node('vector', 20, 40, 120, 20)
    guide.network = pathNetwork('M0 10L120 10')
    guide.fills = [paint('#111827')]

    // Multi-color compound group: holed red badge + solid cyan tip
    const partA = node('vector', 0, 0, 20, 20)
    partA.network = {
      ...pathNetwork('M0 0L20 0L20 20L0 20ZM5 5L15 5L15 15L5 15Z'),
      fillRule: 'evenodd',
    }
    partA.fills = [paint('#ef4444')]

    const partB = node('vector', 20, 4, 16, 12)
    partB.network = pathNetwork('M0 0L16 0L16 12L0 12Z')
    partB.fills = [paint('#06b6d4')]

    const srcGroup = node('group', 100, 100, 36, 20)
    srcGroup.name = 'Two-ToneNib'
    srcGroup.fills = []
    srcGroup.children = [partA.id, partB.id]

    for (const item of [guide, partA, partB, srcGroup]) doc.nodes[item.id] = item
    doc.pages[0].children = [guide.id, srcGroup.id]

    const editor = new Editor(doc)
    const host = document.createElement('div')
    document.body.appendChild(host)
    const root = createRoot(host)

    function BrushHarness() {
      const snap = useSyncExternalStore(editor.subscribe, editor.snapshot)
      return (
        <PendingEditContext.Provider value={editor}>
          <VectorBrushPanel editor={editor} node={snap.doc.nodes[guide.id]} />
        </PendingEditContext.Provider>
      )
    }

    try {
      await act(async () => {
        root.render(<BrushHarness />)
      })
      const details = host.querySelector('details')!
      await act(async () => {
        details.open = true
        details.dispatchEvent(new Event('toggle'))
      })
      expect(host.querySelector('select')).toBeNull()
      const sourceTrigger = host.querySelector<HTMLButtonElement>('button[aria-label="笔刷源图形"]')!
      await act(async () => { sourceTrigger.click() })
      const sourceMenu = document.querySelector<HTMLElement>('[role="listbox"][aria-label="笔刷源图形"]')!
      await act(async () => {
        sourceMenu.querySelector<HTMLButtonElement>(`[role="option"][data-value="${srcGroup.id}"]`)!.click()
      })
      const applyBtn = [...host.querySelectorAll('button')].find(button => button.textContent === '应用 Scatter 笔刷')!
      await act(async () => {
        applyBtn.click()
      })

      const applied = editor.state.doc.nodes[guide.id].vectorBrush!
      expect(applied.layers).toHaveLength(2)
      expect(applied.layers![0].color).toBe('#ef4444')
      expect(applied.layers![1].color).toBe('#06b6d4')
      expect(applied.sourceBounds).toEqual([0, 0, 36, 20])
      expect(kernelSvgPaths(editor.state.doc.nodes[guide.id])?.fill.length).toBeGreaterThan(20)

      // Capture real stylus tilt via PencilInput + freehandNode
      const pen = new PencilInput(7, true)
      pen.append(
        [
          { clientX: 0, clientY: 0, pressure: 0.4, pointerId: 7, pointerType: 'pen', tiltX: 10, tiltY: 0 },
          { clientX: 60, clientY: 10, pressure: 0.7, pointerId: 7, pointerType: 'pen', tiltX: 45, tiltY: -20 },
          { clientX: 120, clientY: 0, pressure: 0.9, pointerId: 7, pointerType: 'pen', tiltX: 70, tiltY: -35 },
        ],
        p => ({ x: p.clientX, y: p.clientY }),
      )
      const strokeNode = freehandNode('tilted-stroke', pen.samples, { ...defaultBrush(), style: 'slasher' }, 1, 'brush', 'figma')
      expect(strokeNode.vectorBrush?.tiltSamples?.length).toBeGreaterThanOrEqual(2)
      expect(strokeNode.vectorBrush?.tiltScale).toBeGreaterThan(0)
      await act(async () => {
        editor.change('添加倾角画笔', d => {
          d.nodes[strokeNode.id] = strokeNode
          d.pages[0].children.push(strokeNode.id)
        })
      })
      expect(editor.state.doc.schemaVersion).toBe(38)
      expect(() => validate_document_json(JSON.stringify(editor.state.doc))).not.toThrow()
    } finally {
      await act(async () => root.unmount())
      host.remove()
      editor.dispose()
    }
  })

  it('synthesizes multi-level nested Auto Layout frames from scattered 2D siblings in one atomic undo step', () => {
    const doc = blank()
    const items: [string, number, number, number, number][] = [
      ['Header', 20, 20, 300, 40],
      ['Avatar', 20, 80, 48, 48],
      ['Title', 84, 80, 200, 20],
      ['Subtitle', 84, 108, 180, 20],
      ['Cancel', 20, 152, 140, 36],
      ['Confirm', 180, 152, 140, 36],
    ]
    const createdIds: string[] = []
    for (const [name, x, y, w, h] of items) {
      const n = node('rectangle', x, y, w, h)
      n.name = name
      doc.nodes[n.id] = n
      doc.pages[0].children.push(n.id)
      createdIds.push(n.id)
    }

    const editor = new Editor(doc)
    try {
      editor.select(createdIds)
      editor.autoLayout(undefined)

      expect(editor.state.doc.pages[0].children).toHaveLength(1)
      const outerId = editor.state.doc.pages[0].children[0]
      const outer = editor.state.doc.nodes[outerId]
      expect(outer.kind).toBe('frame')
      expect(outer.layout?.mode).toBe('vertical')
      expect(outer.children).toHaveLength(3)

      const midRow = editor.state.doc.nodes[outer.children[1]]
      expect(midRow.kind).toBe('frame')
      expect(midRow.layout?.mode).toBe('horizontal')
      expect(midRow.children).toHaveLength(2)

      const innerCol = editor.state.doc.nodes[midRow.children[1]]
      expect(innerCol.kind).toBe('frame')
      expect(innerCol.layout?.mode).toBe('vertical')
      expect(innerCol.children).toHaveLength(2)

      const footRow = editor.state.doc.nodes[outer.children[2]]
      expect(footRow.kind).toBe('frame')
      expect(footRow.layout?.mode).toBe('horizontal')
      expect(footRow.children).toHaveLength(2)

      // Single undo restores the 6 flat scattered siblings
      editor.undo()
      expect(editor.state.doc.pages[0].children).toEqual(createdIds)
    } finally {
      editor.dispose()
    }
  })

  it('executes Figma Rich-Text Range read/write/edit APIs inside the QuickJS plugin sandbox', async () => {
    const editor = new Editor(blank())
    try {
      const archive = zipSync({
        'manifest.json': strToU8(
          JSON.stringify({
            name: 'Rich Text Plugin',
            id: 'test.rich.text',
            api: '1.0.0',
            main: 'code.js',
            editorType: ['figma'],
          }),
        ),
        'code.js': strToU8(`
          figma.loadFontAsync({ family: 'Noto Sans SC', style: 'Bold' }).then(function () {
            const t = figma.createText()
            t.name = 'RichBanner'
            t.characters = 'Hello Figma'
            t.deleteCharacters(5, 11)
            t.insertCharacters(5, ' World!')
            t.setRangeFontSize(0, 5, 36)
            t.setRangeFontName(0, 5, { family: 'Noto Sans SC', style: 'Bold' })
            t.setRangeFills(6, 12, [{ type: 'SOLID', color: { r: 1, g: 0, b: 0.25 } }])
            t.setRangeTextDecoration(0, 5, 'UNDERLINE')
            t.setRangeTextCase(6, 12, 'UPPER')
            t.setRangeLetterSpacing(0, 5, { unit: 'PIXELS', value: 2 })
            t.setRangeLineHeight(0, 12, { unit: 'PERCENT', value: 150 })
            t.setRangeHyperlink(6, 12, { type: 'URL', value: 'https://futureox.design/docs' })

            const mixedSize = t.getRangeFontSize(0, 12) === figma.mixed
            const headSize = t.getRangeFontSize(0, 5)
            const tailLink = t.getRangeHyperlink(6, 12)
            const segs = t.getStyledTextSegments(['fontSize', 'fills', 'hyperlink', 'textDecoration', 'textCase'])
            figma.closePlugin(JSON.stringify({
              chars: t.characters,
              mixedSize: mixedSize,
              headSize: headSize,
              link: tailLink && tailLink.value,
              segCount: segs.length,
            }))
          })
        `),
      })
      const bundle = pluginBundleFromZip(archive)
      const session = await openPlugin(editor, bundle)
      const summary = JSON.parse(session.closeMessage)
      expect(summary).toEqual({
        chars: 'Hello World!',
        mixedSize: true,
        headSize: 36,
        link: 'https://futureox.design/docs',
        segCount: 3,
      })

      const textNode = Object.values(editor.state.doc.nodes).find((n: DesignNode) => n.name === 'RichBanner')!
      expect(textNode.text).toBe('Hello World!')
      expect(textNode.textRuns?.[0]).toMatchObject({
        start: 0,
        end: 5,
        fontSize: 36,
        weight: 700,
        underline: true,
        letterSpacing: 2,
      })
      expect(textNode.textRuns?.[1]).toMatchObject({
        start: 5,
        end: 6,
        lineHeight: 1.5,
      })
      expect(textNode.textRuns?.[2]).toMatchObject({
        start: 6,
        end: 12,
        color: '#ff0040',
        textCase: 'upper',
        link: 'https://futureox.design/docs',
      })

      for (let i = 0; i < session.flushes; i++) editor.undo()
      expect(Object.values(editor.state.doc.nodes).find(n => n.name === 'RichBanner')).toBeUndefined()
    } finally {
      editor.dispose()
    }
  })

  it('loads and executes local .sketchplugin bundles with sketch/dom, sketch/ui, and sketch/settings inside QuickJS', async () => {
    const editor = new Editor(blank())
    const notices: string[] = []
    try {
      const sketchZip = zipSync({
        'CardBuilder.sketchplugin/Contents/Sketch/manifest.json': strToU8(
          JSON.stringify({
            name: 'Card Builder',
            identifier: 'com.example.sketch.cardbuilder',
            version: '1.2.0',
            commands: [
              {
                name: 'Generate Card',
                identifier: 'generate-card',
                script: 'commands/main.js',
                handler: 'onRun',
              },
            ],
          }),
        ),
        'CardBuilder.sketchplugin/Contents/Sketch/commands/helper.js': strToU8(`
          module.exports = {
            brandColor: '#2563ebff',
            badgeTitle: 'Sketch Plugin Ready'
          }
        `),
        'CardBuilder.sketchplugin/Contents/Sketch/commands/main.js': strToU8(`
          const dom = require('sketch/dom')
          const UI = require('sketch/ui')
          const Settings = require('sketch/settings')
          const helper = require('./helper')

          function onRun(context) {
            const doc = dom.getSelectedDocument()
            const page = doc.selectedPage
            const board = new dom.Artboard({
              name: 'Sketch Artboard',
              parent: page,
              frame: new dom.Rectangle(40, 60, 320, 200),
              background: { enabled: true, color: '#f8fafcff' }
            })
            const badge = new dom.ShapePath({
              name: 'Accent Badge',
              parent: board,
              shapeType: dom.ShapePath.ShapeType.Rectangle,
              frame: { x: 24, y: 24, width: 120, height: 36 },
              style: {
                fills: [{ color: helper.brandColor, fillType: dom.Style.FillType.Color }]
              }
            })
            const label = new dom.Text({
              name: 'Card Heading',
              parent: board,
              text: helper.badgeTitle,
              frame: { x: 24, y: 76, width: 240, height: 28 },
              style: { textColor: '#0f172aff', fontSize: 20 }
            })
            const master = new dom.SymbolMaster({
              name: 'ChipMaster',
              parent: page,
              frame: { x: 400, y: 60, width: 80, height: 32 }
            })
            const inst = master.createNewInstance()
            inst.name = 'ChipInstance'
            inst.parent = board
            inst.frame = { x: 24, y: 120, width: 80, height: 32 }

            Settings.setLayerSettingForKey(badge, 'themeRole', { token: 'primary' })
            const readBack = Settings.layerSettingForKey(badge, 'themeRole')
            UI.message('Built: ' + label.text + ' (' + readBack.token + ')')
          }
        `),
      })

      const bundle = pluginBundleFromZip(sketchZip)
      expect(bundle.manifest.name).toBe('Card Builder')
      expect(bundle.manifest.id).toBe('com.example.sketch.cardbuilder')

      const run = await openPlugin(editor, bundle, {
        onNotify: msg => notices.push(msg),
      })
      expect(run.closed).toBe(true)
      expect(notices).toContain('Built: Sketch Plugin Ready (primary)')

      const nodes = Object.values(editor.state.doc.nodes)
      const board = nodes.find(n => n.name === 'Sketch Artboard')!
      const badge = nodes.find(n => n.name === 'Accent Badge')!
      const heading = nodes.find(n => n.name === 'Card Heading')!
      const chipInst = nodes.find(n => n.name === 'ChipInstance')!
      expect(board.kind).toBe('frame')
      expect(board.width).toBe(320)
      expect(badge.fills[0].color).toBe('#2563eb')
      expect(heading.text).toBe('Sketch Plugin Ready')
      expect(heading.fontSize).toBe(20)
      expect(chipInst.instance).toBeDefined()

      // Undo reverts all Sketch plugin transaction flushes
      for (let i = 0; i < run.flushes; i++) editor.undo()
      expect(Object.values(editor.state.doc.nodes).find(n => n.name === 'Sketch Artboard')).toBeUndefined()
    } finally {
      editor.dispose()
    }
  })
})
