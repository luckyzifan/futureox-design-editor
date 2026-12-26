// @vitest-environment jsdom
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, test, vi } from 'vitest'
import { createRoot } from 'react-dom/client'
import { act } from 'react'
import { Editor, strokeHasInk } from './engine'
import { geometry_json } from './generated/design-kernel/design_kernel'
import { blank, defaultLayout, node, paint, stroke } from './model'
import { dispatchEditorCommand } from './editor-commands'
import { scaleSubtreePatches } from './selection-scale'
import { flattenEditableNetworks } from './commands/flatten-command'
import { allParents } from './geometry'
import { frameCropPatches } from './selection-properties'
import { Inspector } from './Inspector'
import { SettingsDialog } from './SettingsDialog'
import { interfacePreference } from './interface-preference'
import { localizeEditHistoryLabel } from './professional-dialog-messages'
import { TiffPagePickerDialog } from './TiffPagePickerDialog'
import { BitmapEditOverlay } from './BitmapEditOverlay'
import { WorkspaceLibrary } from './WorkspaceLibrary'
import { DesktopCatalog } from './DesktopCatalog'
import type { DesktopSession } from './desktop-session'
import type { DesktopBridge } from './desktop'

describe('PR 5 regressions (#4584, #4585)', () => {
  test('#4584 strokeHasInk aligns with Rust, prevents deleting zero-sideWeight layers or throwing TypeError, preserves Auto Layout slot, and supports mixed Text+Shape outline', async () => {
    const doc = blank('Outline Stroke R5')
    doc.schemaVersion = 38
    const zeroRect = node('rectangle', 10, 10, 80, 50)
    zeroRect.fills = []
    zeroRect.strokeWeights = [0, 0, 0, 0]
    zeroRect.strokes = [stroke('#111111', 4)]

    const mixedRect = node('rectangle', 120, 10, 80, 50)
    mixedRect.fills = []
    mixedRect.strokes = [
      { ...stroke('#ff0000', 4), sideWeights: [0, 0, 0, 0] },
      { ...stroke('#0000ff', 0), sideWeights: [3, 0, 0, 0] },
    ]

    const autoParent = node('frame', 10, 100, 300, 120)
    autoParent.layout = { ...defaultLayout(), mode: 'horizontal', gap: 10 }
    const borderedFrame = node('frame', 0, 0, 80, 60)
    borderedFrame.strokes = [{ ...stroke('#222222', 0), sideWeights: [2, 2, 2, 2] }]
    autoParent.children = [borderedFrame.id]

    doc.nodes[zeroRect.id] = zeroRect
    doc.nodes[mixedRect.id] = mixedRect
    doc.nodes[autoParent.id] = autoParent
    doc.nodes[borderedFrame.id] = borderedFrame
    doc.pages[0].children = [zeroRect.id, mixedRect.id, autoParent.id]

    expect(strokeHasInk(zeroRect, zeroRect.strokes[0])).toBe(false)
    expect(strokeHasInk(mixedRect, mixedRect.strokes[0])).toBe(false)
    expect(strokeHasInk(mixedRect, mixedRect.strokes[1])).toBe(true)
    expect(strokeHasInk(borderedFrame, borderedFrame.strokes[0])).toBe(true)

    const editor = new Editor(doc)
    Object.assign(editor, {
      runGeometry: async (payload: unknown) => JSON.parse(geometry_json(JSON.stringify(payload))),
    })
    try {
      // 1. Outlining zero-weight layer must NOT silently delete it.
      editor.select([zeroRect.id])
      await editor.geometry('outline')
      expect(editor.state.doc.nodes[zeroRect.id]).toBeDefined()

      // 2. Outlining a layer with one inkless stroke + one inked sideWeight stroke must not throw TypeError.
      editor.select([mixedRect.id])
      await expect(editor.geometry('outline')).resolves.toBeUndefined()
      expect(editor.state.doc.nodes[mixedRect.id]).toBeUndefined()
      expect(editor.state.selection.length).toBeGreaterThan(0)

      // 3. Outlining a stroked frame inside Auto Layout admits width=0+sideWeights and sets absolute sizing.
      interfacePreference.set({ uiMode: 'figma' })
      editor.select([borderedFrame.id])
      await dispatchEditorCommand(editor, 'outline-stroke', {})
      const createdOutlineId = editor.state.selection[0]
      const createdOutline = editor.state.doc.nodes[createdOutlineId]
      expect(createdOutline?.kind).toBe('vector')
      expect(createdOutline?.sizing?.absolute).toBe(true)
      expect(editor.state.doc.nodes[borderedFrame.id].strokes).toHaveLength(0)
    } finally {
      editor.dispose()
    }
  })

  test('#4585 K-Scale scales constraints.referenceWidth/Height and recurses into nested non-instance Frames inside component instances', () => {
    const doc = blank('K-Scale R5')
    doc.schemaVersion = 23
    const frame = node('frame', 0, 0, 200, 100)
    const rightChild = node('rectangle', 140, 20, 40, 40)
    rightChild.constraints = { horizontal: 'end', vertical: 'start', referenceWidth: 200, referenceHeight: 100 }
    frame.children = [rightChild.id]

    const master = node('frame', 0, 200, 200, 100)
    master.component = { variants: {}, properties: {} }
    const header = node('frame', 0, 0, 200, 40)
    header.componentKey = 'hdr_key'
    const title = node('text', 10, 8, 120, 24)
    title.text = 'Card Title'
    title.fontSize = 14
    title.componentKey = 'title_key'
    header.children = [title.id]
    master.children = [header.id]

    const inst = node('frame', 300, 200, 200, 100)
    inst.instance = { componentId: master.id, overrides: {}, propertyValues: {} }

    for (const n of [frame, rightChild, master, header, title, inst]) doc.nodes[n.id] = n
    doc.pages[0].children = [frame.id, master.id, inst.id]

    const framePatches = scaleSubtreePatches(doc, [frame.id], 2, { x: 0, y: 0 })
    expect(framePatches[rightChild.id]?.constraints?.referenceWidth).toBe(400)
    expect(framePatches[rightChild.id]?.constraints?.referenceHeight).toBe(200)

    const instPatches = scaleSubtreePatches(doc, [inst.id], 2, { x: 300, y: 200 })
    const instOverrides = instPatches[inst.id]?.instance?.overrides
    expect(instOverrides).toBeDefined()
    expect(instOverrides!['hdr_key']).toBeDefined()
    expect(instOverrides!['title_key']).toBeDefined()
    expect(instOverrides!['title_key'].fontSize).toBe(28)
  })

  test('#4585 Flatten preserves closed faces of plain shapes when merging with filledFaces vector and uses top-most opacity', () => {
    const doc = blank('Flatten R5')
    const tri = node('vector', 0, 0, 100, 100)
    tri.opacity = 0.2
    tri.fills = [paint('#ff0000')]
    tri.network = {
      vertices: [
        { id: 'v0', x: 0, y: 0 },
        { id: 'v1', x: 100, y: 0 },
        { id: 'v2', x: 50, y: 100 },
      ],
      edges: [
        { id: 'e0', from: 'v0', to: 'v1' },
        { id: 'e1', from: 'v1', to: 'v2' },
        { id: 'e2', from: 'v2', to: 'v0' },
      ],
      filledFaces: [['e0', 'e1', 'e2']],
      fillRule: 'nonzero',
    }
    const rect = node('rectangle', 120, 0, 80, 60)
    rect.opacity = 1.0
    rect.fills = [paint('#0000ff')]

    doc.nodes[tri.id] = tri
    doc.nodes[rect.id] = rect
    doc.pages[0].children = [tri.id, rect.id]

    const parents = allParents(doc)
    const res = flattenEditableNetworks(doc, [tri.id, rect.id], doc.pages[0].id, parents, rect, rect)
    expect('vector' in res).toBe(true)
    if (!('vector' in res)) return
    expect(res.vector.opacity).toBeCloseTo(1.0, 6)
    expect(res.vector.network?.edges.length).toBe(7)
    expect(res.vector.network?.filledFaces?.length).toBe(2)
    const faceEdgeCount = res.vector.network!.filledFaces!.reduce((sum, face) => sum + face.length, 0)
    expect(faceEdgeCount).toBe(7)
  })

  test('#4585 Inspector exposes Constraints UI for transparent Group member inside Frame and frameCropPatches rebases frameScoped descendants', () => {
    const prevMode = interfacePreference.getSnapshot().uiMode
    interfacePreference.set({ uiMode: 'figma' })
    const doc = blank('Group Constraints R5')
    const frame = node('frame', 0, 0, 300, 200)
    const grp = node('group', 10, 10, 100, 80)
    const rect = node('rectangle', 20, 20, 60, 40)
    rect.constraints = { horizontal: 'end', vertical: 'start', referenceWidth: 300, referenceHeight: 200, frameScoped: true }
    grp.children = [rect.id]
    frame.children = [grp.id]
    for (const n of [frame, grp, rect]) doc.nodes[n.id] = n
    doc.pages[0].children = [frame.id]

    const patches = frameCropPatches(doc, frame.id, { width: 420, height: 260 })
    expect(patches[rect.id]?.constraints?.referenceWidth).toBe(420)
    expect(patches[rect.id]?.constraints?.referenceHeight).toBe(260)

    const editor = new Editor(doc)
    editor.select([rect.id])
    const host = document.createElement('div')
    document.body.appendChild(host)
    const root = createRoot(host)
    try {
      act(() => { root.render(<Inspector editor={editor} />) })
      const constraintBox = host.querySelector('.constraint-box')
      expect(constraintBox).not.toBeNull()
    } finally {
      interfacePreference.set({ uiMode: prevMode })
      act(() => root.unmount())
      host.remove()
      editor.dispose()
    }
  })

  test('#4585 Restore defaults preserves English locale, undo labels localize, dark enhanced contrast overrides exist, and modals isolate background inert', () => {
    const prev = interfacePreference.getSnapshot()
    interfacePreference.set({ uiMode: 'figma', locale: 'en' })
    const doc = blank('A11y R5')
    const editor = new Editor(doc)
    const host = document.createElement('div')
    const bgSibling = document.createElement('div')
    document.body.appendChild(bgSibling)
    document.body.appendChild(host)
    const root = createRoot(host)
    try {
      // 1. SettingsDialog Restore preference defaults preserves English locale.
      act(() => { root.render(<SettingsDialog editor={editor} onClose={() => {}} />) })
      const restoreBtn = [...document.querySelectorAll<HTMLButtonElement>('button')].find(b => b.textContent?.includes('Restore preference defaults'))
      expect(restoreBtn).toBeDefined()
      act(() => { restoreBtn!.click() })
      expect(interfacePreference.getSnapshot().locale).toBe('en')
      act(() => root.unmount())

      // 2. Undo/Redo labels localize in English without raw CJK leakage.
      expect(localizeEditHistoryLabel('创建矩形', 'en')).toBe('Create Rectangle')
      expect(localizeEditHistoryLabel('修改约束', 'en')).toBe('Edit Constraints')
      expect(localizeEditHistoryLabel('未登记中文动作', 'en')).toBeUndefined()
      expect(localizeEditHistoryLabel('创建矩形', 'zh-CN')).toBe('创建矩形')

      // 3. Dark mode enhanced contrast CSS overrides cover workspace & portaled modals.
      const modalCss = readFileSync(join(__dirname, 'modal-system.css'), 'utf8')
      expect(modalCss).toContain(':root[data-figma-appearance="dark"][data-enhanced-contrast="true"]')
      expect(modalCss).toContain(':root[data-enhanced-contrast="true"] .editor-shell[data-ui-mode]')
      expect(modalCss).toContain('.settings-backdrop')

      // 4. TiffPagePickerDialog, BitmapEditOverlay, WorkspaceLibrary, DesktopCatalog isolate background with inert.
      const modalRoot = createRoot(host)
      act(() => {
        modalRoot.render(
          <TiffPagePickerDialog
            editor={editor}
            locale="en"
            request={{ fileName: 'multi.tiff', data: '', pages: [{ index: 0, width: 10, height: 10 }], anchor: { x: 0, y: 0 } }}
            onClose={() => {}}
          />,
        )
      })
      expect(bgSibling.hasAttribute('inert')).toBe(true)

      const imgLayer = node('rectangle', 0, 0, 10, 10)
      editor.change('Bitmap fixture',draft=>{draft.nodes[imgLayer.id]=imgLayer;draft.pages[0].children.push(imgLayer.id)})
      act(() => {
        modalRoot.render(
          <BitmapEditOverlay
            editor={editor}
            node={imgLayer}
            paintId="p1"
            imageUri=""
            initialBuffer={{ width: 2, height: 2, data: new Uint8ClampedArray(16) }}
            onClose={() => {}}
          />,
        )
      })
      expect(bgSibling.hasAttribute('inert')).toBe(true)

      const fakeSession = {
        activeDocumentId: null,
        status: { error: '' },
        listWorkspace: vi.fn().mockResolvedValue({ status: 'ok', documents: [] }),
        openWorkspace: vi.fn(),
        listRevisions: vi.fn(),
        trashWorkspace: vi.fn(),
        restoreWorkspace: vi.fn(),
      } as unknown as DesktopSession
      act(() => { modalRoot.render(<WorkspaceLibrary session={fakeSession} onClose={() => {}} />) })
      expect(bgSibling.hasAttribute('inert')).toBe(true)

      const fakeBridge = {
        listCatalog: vi.fn().mockResolvedValue({ status: 'ok', projects: [], directories: [], files: [] }),
      } as unknown as DesktopBridge
      act(() => { modalRoot.render(<DesktopCatalog bridge={fakeBridge} onOpen={vi.fn()} onClose={() => {}} />) })
      expect(bgSibling.hasAttribute('inert')).toBe(true)

      act(() => modalRoot.unmount())
      expect(bgSibling.hasAttribute('inert')).toBe(false)
    } finally {
      interfacePreference.set({ uiMode: prev.uiMode, locale: prev.locale })
      host.remove()
      bgSibling.remove()
      editor.dispose()
    }
  })
})
