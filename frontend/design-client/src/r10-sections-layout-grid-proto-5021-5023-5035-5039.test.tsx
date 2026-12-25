import { readFileSync } from 'node:fs'
import { installCanvasGestureDom } from './canvas-gesture-test-dom'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'

const bootstrap = await vi.hoisted(async () => {
  const { installDom } = await import('./test-dom')
  return installDom(['window', 'document', 'navigator'])
})
bootstrap.window.close()
import { Canvas } from './Canvas'
import { CanvasLayoutHandles } from './CanvasLayoutHandles'
import { DesignTools } from './DesignTools'
import { Editor } from './engine'
import { Inspector } from './Inspector'
import { Layers } from './Layers'
import { LayoutPanel } from './LayoutPanel'
import { MultiSelectionInspector } from './MultiSelectionInspector'
import { PrototypeFlowsPanel } from './PrototypeFlowsPanel'
import { canvasDropFrame } from './canvas-drop'
import { dispatchEditorCommand } from './editor-commands'
import { emptySystem } from './design-system'
import { canRenamePageTo, realPages } from './fig-document'
import { apply, worldMatrix } from './geometry'
import { applyInterfaceLayout } from './interface-layout'
import { interfacePreference } from './interface-preference'
import { layerSelection } from './layer-selection'
import { blank, defaultLayout, node, paint, type DesignDocument } from './model'
import { PendingEditContext } from './pending-edit-context'
import { setPrototypeTab } from './prototype-chrome'
import { addPrototypeFlow, outerPrototypeFrame, topLevelPrototypeTargets } from './prototype-flows'
import { editableFrameCrop, frameCropPatches } from './selection-properties'
import { shortcutPreference } from './shortcut-preference'
import { enclosedSketchFrameLayers } from './sketch-frame-creation'

vi.mock('./kernel/Surface', async () => {
  const { useLayoutEffect } = await import('react')
  return {
    KernelSurface(props: import('./kernel/Surface').SurfaceProps) {
      useLayoutEffect(() => {
        props.onPresentation?.({ ...props, epoch: props.presentationEpoch ?? 0, pixelRatio: 1, managed: false })
      }, [props.document, props.pageId, props.view, props.width, props.height, props.presentationEpoch, props.onPresentation])
      return <div data-testid="surface-boundary" />
    },
  }
})

let dom: ReturnType<typeof installCanvasGestureDom>['dom']
let root: Root
let mount: HTMLDivElement
const editors: Editor[] = []

function makeEditor(doc: DesignDocument = blank()): Editor {
  const ed = new Editor(doc)
  ed.set({ view: { x: 0, y: 0, zoom: 1 }, snap: false, snapPixels: false })
  editors.push(ed)
  return ed
}

function pointer(target: EventTarget, type: string, x: number, y: number, extra: Record<string, unknown> = {}) {
  const event = new MouseEvent(type, { bubbles: true, cancelable: true, clientX: x, clientY: y, button: 0, ...extra })
  Object.defineProperties(event, {
    pointerId: { value: (extra.pointerId as number | undefined) ?? 1 },
    isPrimary: { value: true },
    pointerType: { value: 'mouse' },
  })
  target.dispatchEvent(event)
  return event
}

function setInputValue(input: HTMLInputElement, value: string) {
  input.focus()
  const setter = Object.getOwnPropertyDescriptor(dom.window.HTMLInputElement.prototype, 'value')?.set
  setter?.call(input, value)
  input.dispatchEvent(new dom.window.Event('input', { bubbles: true }))
  input.dispatchEvent(new dom.window.Event('change', { bubbles: true }))
  input.dispatchEvent(new dom.window.KeyboardEvent('keyup', { key: 'Unidentified', bubbles: true }))
}

beforeEach(() => {
  ;({ dom } = installCanvasGestureDom())
  localStorage.clear()
  shortcutPreference.set('figma-like')
  applyInterfaceLayout('figma')
  interfacePreference.set({ uiMode: 'figma', locale: 'zh-CN' })
  setPrototypeTab('design')
  mount = document.createElement('div')
  document.body.append(mount)
  root = createRoot(mount)
})

afterEach(async () => {
  await act(async () => root.unmount())
  while (editors.length) editors.pop()?.dispose()
  interfacePreference.reset()
  setPrototypeTab('design')
  dom.window.close()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('#5021 Figma sections resize, auto-layout guard, component-set drop, and mask adoption', () => {
  test('left-edge resize of a section compensates direct children to preserve exact world coordinates', async () => {
    const doc = blank('Section resize')
    const sec = node('section', 140, 40, 260, 200)
    sec.name = 'SecResize'
    const child = node('frame', 80, 30, 100, 80)
    child.name = 'ChildFrame'
    sec.children = [child.id]
    doc.nodes[sec.id] = sec
    doc.nodes[child.id] = child
    doc.pages[0].children = [sec.id]

    const editor = makeEditor(doc)
    editor.select([sec.id])
    expect(editableFrameCrop(editor)).toBe(sec.id)

    // Pure contract check on frameCropPatches
    const patches = frameCropPatches(editor.state.doc, sec.id, { transform: [1, 0, 0, 1, 60, 40], width: 340, height: 200 })
    expect(patches[child.id]?.transform?.[4]).toBeCloseTo(160, 5)

    // Mounted Canvas left-edge drag from x=140 -> x=60
    await act(async () => { root.render(<Canvas editor={editor} />) })
    const leftEdge = mount.querySelector<SVGLineElement>('[data-testid="resize-edge-3"]')
    expect(leftEdge).not.toBeNull()
    const canvasHost = mount.querySelector<HTMLElement>('[data-testid="canvas"]')!
    await act(async () => {
      pointer(leftEdge!, 'pointerdown', 140, 140)
      pointer(canvasHost, 'pointermove', 60, 140)
      pointer(canvasHost, 'pointerup', 60, 140)
    })

    const nextDoc = editor.state.doc
    const nextSec = nextDoc.nodes[sec.id]
    const nextChild = nextDoc.nodes[child.id]
    expect(nextSec.transform[4]).toBeCloseTo(60, 3)
    expect(nextSec.width).toBeCloseTo(340, 3)
    expect(nextChild.transform[4]).toBeCloseTo(160, 3)
    const childWorld = apply(worldMatrix(nextDoc, child.id), { x: 0, y: 0 })
    expect(childWorld.x).toBeCloseTo(220, 3)
    expect(childWorld.y).toBeCloseTo(70, 3)
  })

  test('forbids Auto Layout, Create Component, and Mask on Figma sections and hides unsupported controls', async () => {
    const doc = blank('Section guards')
    const parentSec = node('section', 0, 0, 300, 200)
    const nestedSec = node('section', 20, 20, 120, 80)
    const siblingSec = node('section', 340, 0, 200, 200)
    parentSec.children = [nestedSec.id]
    for (const item of [parentSec, nestedSec, siblingSec]) doc.nodes[item.id] = item
    doc.pages[0].children = [parentSec.id, siblingSec.id]

    const editor = makeEditor(doc)
    editor.select([parentSec.id])
    expect(() => editor.autoLayout()).toThrow(/Sections do not support Auto Layout/)
    expect(() => editor.autoLayout('horizontal')).toThrow(/Sections do not support Auto Layout/)
    expect(editor.state.doc.nodes[parentSec.id].kind).toBe('section')
    expect(editor.state.doc.nodes[parentSec.id].layout).toBeUndefined()

    // Multi-select containing sections also rejects Shift+A
    editor.select([parentSec.id, siblingSec.id])
    expect(() => editor.autoLayout()).toThrow(/Sections do not support Auto Layout/)
    expect(editor.state.doc.pages[0].children).toEqual([parentSec.id, siblingSec.id])

    // Mask command on section is blocked in Figma mode
    editor.select([parentSec.id])
    await dispatchEditorCommand(editor, 'mask-selection')
    expect(editor.state.doc.nodes[parentSec.id].mask).toBe(false)

    // Inspector hides +, direction radios, ◇ and ◐ for single section
    await act(async () => {
      root.render(<PendingEditContext.Provider value={editor}><Inspector editor={editor} /></PendingEditContext.Provider>)
    })
    expect(mount.querySelector('[data-testid="figma-quick-create-component"]')).toBeNull()
    expect(mount.querySelector('[data-testid="figma-quick-mask"]')).toBeNull()
    expect(mount.querySelector('button[aria-label="添加自动布局"]')).toBeNull()
    expect(mount.querySelector('[role="radiogroup"][aria-label="布局方向"]')).toBeNull()

    // MultiSelectionInspector disables create-component, mask, and auto-layout when sections are selected
    editor.select([parentSec.id, siblingSec.id])
    await act(async () => {
      root.render(
        <PendingEditContext.Provider value={editor}>
          <MultiSelectionInspector editor={editor} nodes={[editor.state.doc.nodes[parentSec.id], editor.state.doc.nodes[siblingSec.id]]} />
        </PendingEditContext.Provider>,
      )
    })
    expect(mount.querySelector<HTMLButtonElement>('[data-testid="figma-quick-create-component"]')?.disabled).toBe(true)
    expect(mount.querySelector<HTMLButtonElement>('[data-testid="figma-quick-mask"]')?.disabled).toBe(true)
    expect(mount.querySelector<HTMLButtonElement>('button[aria-label="添加自动布局"]')?.disabled).toBe(true)
  })

  test('blocks dropping a section into a componentSet while allowing plain section nesting', () => {
    const doc = blank('Section drop')
    const compSet = node('section', 0, 0, 260, 180)
    compSet.componentSet = true
    const plainSec = node('section', 320, 0, 260, 180)
    const dragged = node('section', 620, 0, 100, 80)
    for (const item of [compSet, plainSec, dragged]) doc.nodes[item.id] = item
    doc.pages[0].children = [compSet.id, plainSec.id, dragged.id]

    expect(canvasDropFrame(doc, doc.pages[0].id, [dragged.id], { x: 100, y: 90 })).toBeUndefined()
    expect(canvasDropFrame(doc, doc.pages[0].id, [dragged.id], { x: 420, y: 90 })).toBe(plainSec.id)
  })

  test('unrelated mask elsewhere on page does not block Shift+S section adoption, while partial overlapping mask chains stay intact', () => {
    const doc = blank('Section adoption')
    const farMask = node('rectangle', 10, 10, 40, 40)
    farMask.mask = true
    const adoptF1 = node('frame', 520, 560, 60, 60)
    const adoptF2 = node('frame', 600, 560, 60, 60)
    const nearMask = node('rectangle', 200, 200, 80, 80)
    nearMask.mask = true
    const maskedSibling = node('rectangle', 210, 210, 60, 60)
    for (const item of [farMask, adoptF1, adoptF2, nearMask, maskedSibling]) doc.nodes[item.id] = item
    doc.pages[0].children = [farMask.id, adoptF1.id, adoptF2.id, nearMask.id, maskedSibling.id]

    // Drawing section around AdoptF1 + AdoptF2 adopts both despite FarMask at (10, 10)
    const adopted = enclosedSketchFrameLayers(doc, doc.pages[0].id, [1, 0, 0, 1, 500, 540], 200, 120, true)
    expect(adopted.map(item => item.id)).toEqual([adoptF1.id, adoptF2.id])

    // Drawing section around ONLY maskedSibling (leaving overlapping nearMask outside) keeps mask chain intact
    const partial = enclosedSketchFrameLayers(doc, doc.pages[0].id, [1, 0, 0, 1, 205, 205], 70, 70, true)
    expect(partial).toEqual([])
  })
})

describe('#5022 Layers & Pages Panel fixes', () => {
  test('Cmd+R on a collapsed child expands ancestors, mounts rename input, and clears renamingLayer on Escape or selection change', async () => {
    const doc = blank('Collapsed rename')
    const parent = node('frame', 0, 0, 200, 200)
    parent.name = 'CollapseParent'
    const child = node('rectangle', 10, 10, 50, 50)
    child.name = 'DeepChild'
    const sibling = node('rectangle', 240, 0, 50, 50)
    sibling.name = 'SiblingBox'
    parent.children = [child.id]
    for (const item of [parent, child, sibling]) doc.nodes[item.id] = item
    doc.pages[0].children = [parent.id, sibling.id]

    const editor = makeEditor(doc)
    await act(async () => {
      root.render(<PendingEditContext.Provider value={editor}><Layers editor={editor} showPages={false} /></PendingEditContext.Provider>)
    })
    // Select DeepChild, then collapse all layers so DeepChild unmounts
    await act(async () => { editor.select([child.id]) })
    const collapseAllBtn = mount.querySelector<HTMLButtonElement>('button[aria-label="折叠全部图层"]')!
    await act(async () => { collapseAllBtn.click() })
    expect(mount.querySelector(`[data-testid="layer-${child.id}"]`)).toBeNull()

    // Cmd+R (rename command) expands CollapseParent and mounts rename input
    await act(async () => { await dispatchEditorCommand(editor, 'rename') })
    expect(editor.state.renamingLayer).toBe(child.id)
    expect(mount.querySelector(`[data-testid="layer-${child.id}"]`)).not.toBeNull()
    const input = mount.querySelector<HTMLInputElement>('input[aria-label="重命名图层"]')
    expect(input).not.toBeNull()

    // Escape clears renamingLayer cleanly
    await act(async () => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))
    })
    expect(editor.state.renamingLayer).toBeNull()

    // Even if renamingLayer is set and selection switches to SiblingBox, renamingLayer clears
    await act(async () => { editor.set({ renamingLayer: child.id }) })
    await act(async () => { editor.select([sibling.id]) })
    expect(editor.state.renamingLayer).toBeNull()
  })

  test('prevents renaming the last real page to --- and switches active page when an empty active page becomes ---', async () => {
    const doc = blank('Page rename')
    const page1Id = doc.pages[0].id
    const editor = makeEditor(doc)

    expect(canRenamePageTo(editor.state.doc, page1Id, '---')).toBe(false)
    editor.renamePage('---', page1Id)
    expect(realPages(editor.state.doc)).toHaveLength(1)
    expect(editor.state.doc.pages[0].name).not.toBe('---')

    // With a second real page present, renaming empty active page1 to --- switches active page to page2
    editor.addPage()
    const page2Id = editor.state.page
    editor.switchPage(page1Id)
    expect(canRenamePageTo(editor.state.doc, page1Id, '---')).toBe(true)
    editor.renamePage('---', page1Id)
    expect(editor.state.doc.pages[0].name).toBe('---')
    expect(editor.state.page).toBe(page2Id)
    expect(realPages(editor.state.doc).map(p => p.id)).toEqual([page2Id])
  })

  test('Figma visibility eye drag-scrub commits even when pointerup lands past the sidebar right edge', async () => {
    const doc = blank('Eye scrub')
    const r1 = node('rectangle', 0, 0, 40, 40)
    const r2 = node('rectangle', 50, 0, 40, 40)
    const r3 = node('rectangle', 100, 0, 40, 40)
    for (const item of [r1, r2, r3]) doc.nodes[item.id] = item
    doc.pages[0].children = [r1.id, r2.id, r3.id]

    const editor = makeEditor(doc)
    await act(async () => {
      root.render(<PendingEditContext.Provider value={editor}><Layers editor={editor} showPages={false} /></PendingEditContext.Provider>)
    })
    const listEl = mount.querySelector<HTMLDivElement>('.layer-list')!
    listEl.getBoundingClientRect = () => ({ left: 0, top: 0, right: 240, bottom: 300, width: 240, height: 300, x: 0, y: 0, toJSON: () => ({}) }) as DOMRect
    const rows = [...mount.querySelectorAll<HTMLElement>('[role="treeitem"]')]
    expect(rows).toHaveLength(3)
    const eye0 = rows[0].querySelector<HTMLButtonElement>('[data-layer-toggle="visible"]')!
    const origElementFromPoint = document.elementFromPoint
    document.elementFromPoint = (x: number, y: number) => {
      if (x > 240) return null
      const idx = Math.min(2, Math.max(0, Math.floor(y / 32)))
      return rows[idx] ?? null
    }
    try {
      await act(async () => {
        pointer(eye0, 'pointerdown', 228, 16, { pointerId: 7 })
        pointer(window, 'pointermove', 228, 48, { pointerId: 7 })
        pointer(window, 'pointermove', 228, 80, { pointerId: 7 })
        // Release 10px past sidebar right edge onto canvas
        pointer(window, 'pointerup', 250, 80, { pointerId: 7 })
      })
    } finally {
      document.elementFromPoint = origElementFromPoint
    }
    expect(editor.state.doc.nodes[r1.id].visible).toBe(false)
    expect(editor.state.doc.nodes[r2.id].visible).toBe(false)
    expect(editor.state.doc.nodes[r3.id].visible).toBe(false)
  })

  test('excludes componentSet from Go to Section, ignores hidden image fills in image/shape classification, and renders wrap auto-layout icon', async () => {
    const doc = blank('Layer chrome')
    doc.schemaVersion = 4
    const realSec = node('section', 0, 0, 200, 150)
    realSec.name = 'RealSec'
    const compSet = node('section', 240, 0, 200, 150)
    compSet.name = 'ButtonSet'
    compSet.componentSet = true
    const hiddenImgRect = node('rectangle', 0, 200, 80, 80)
    hiddenImgRect.name = 'HiddenImgRect'
    hiddenImgRect.fills = [
      paint('#3366ff'),
      { ...paint('#ffffff'), kind: 'image', image: 'data:image/png;base64,AA==', visible: false },
    ]
    const wrapAL = node('frame', 120, 200, 140, 80)
    wrapAL.name = 'ALWrapBox'
    wrapAL.layout = { ...defaultLayout(), mode: 'horizontal', wrap: true }
    const plainAL = node('frame', 280, 200, 140, 80)
    plainAL.name = 'ALPlainBox'
    plainAL.layout = { ...defaultLayout(), mode: 'horizontal', wrap: false }
    for (const item of [realSec, compSet, hiddenImgRect, wrapAL, plainAL]) doc.nodes[item.id] = item
    doc.pages[0].children = [realSec.id, compSet.id, hiddenImgRect.id, wrapAL.id, plainAL.id]

    const editor = makeEditor(doc)
    await act(async () => {
      root.render(<PendingEditContext.Provider value={editor}><Layers editor={editor} showPages={false} /></PendingEditContext.Provider>)
    })

    // Go to section excludes componentSet
    const sectionTrigger = mount.querySelector<HTMLButtonElement>('button[aria-label="转到分区…"]')!
    expect(mount.querySelector('select[aria-label="转到分区…"]')).toBeNull()
    await act(async () => { sectionTrigger.click() })
    const sectionLabels = [...document.querySelectorAll<HTMLButtonElement>('[role="listbox"][aria-label="转到分区…"] [role="option"]')]
      .map(opt => opt.textContent)
    expect(sectionLabels).toContain('RealSec')
    expect(sectionLabels).not.toContain('ButtonSet')
    await act(async () => { sectionTrigger.click() })

    // Wrap auto-layout gets distinct auto-layout-wrap icon kind
    const wrapIcon = mount.querySelector(`[data-testid="layer-${wrapAL.id}"] [data-layer-icon-kind]`)
    const plainIcon = mount.querySelector(`[data-testid="layer-${plainAL.id}"] [data-layer-icon-kind]`)
    expect(wrapIcon?.getAttribute('data-layer-icon-kind')).toBe('auto-layout-wrap')
    expect(plainIcon?.getAttribute('data-layer-icon-kind')).toBe('auto-layout-horizontal')

    // Hidden image fill does NOT classify rectangle as image
    const rectIcon = mount.querySelector(`[data-testid="layer-${hiddenImgRect.id}"] [data-layer-icon-kind]`)
    expect(rectIcon?.getAttribute('data-layer-icon-kind')).toBe('rectangle')

    const openSearch = async () => {
      const toggle = mount.querySelector<HTMLButtonElement>('button[aria-label="搜索图层"]')!
      if (toggle.getAttribute('aria-expanded') !== 'true') {
        await act(async () => { toggle.click(); for (let i = 0; i < 10; i++) await Promise.resolve() })
      }
    }
    const closeSearch = async () => {
      const toggle = mount.querySelector<HTMLButtonElement>('button[aria-label="搜索图层"]')!
      if (toggle.getAttribute('aria-expanded') === 'true') {
        await act(async () => { toggle.click(); for (let i = 0; i < 10; i++) await Promise.resolve() })
      }
    }
    await openSearch()
    const imgChip = mount.querySelector<HTMLButtonElement>('[data-layer-filter="image"]')!
    await act(async () => { imgChip.click() })
    await closeSearch()
    expect(mount.querySelector(`[data-testid="layer-${hiddenImgRect.id}"]`)).toBeNull()
    await openSearch()
    const imgChipAgain = mount.querySelector<HTMLButtonElement>('[data-layer-filter="image"]')!
    await act(async () => { imgChipAgain.click() })
    await closeSearch()
    expect(mount.querySelector(`[data-testid="layer-${hiddenImgRect.id}"]`)).not.toBeNull()

    await openSearch()
    const shapeChip = mount.querySelector<HTMLButtonElement>('[data-layer-filter="shape"]')!
    await act(async () => { shapeChip.click() })
    await closeSearch()
    expect(mount.querySelector(`[data-testid="layer-${hiddenImgRect.id}"]`)).not.toBeNull()
  })
})

describe('#5023 Auto Layout & Constraints fixes', () => {
  test('switches layout direction with bound layout.gap/padding variables and clears layout errors on selection change', async () => {
    const doc = blank('Bound gap layout')
    doc.schemaVersion = 6
    doc.designSystem = emptySystem()
    doc.designSystem.collections.space = { name: 'Spacing', modes: ['base'], defaultMode: 'base' }
    doc.designSystem.variables['gap-md'] = { name: 'gap/md', collection: 'space', kind: 'number', values: { base: 16 } }
    doc.designSystem.variables['size-w'] = { name: 'size/w', collection: 'space', kind: 'number', values: { base: 200 } }

    const alFrame = node('frame', 0, 0, 220, 120)
    alFrame.layout = { ...defaultLayout(), mode: 'horizontal', gap: 16, padding: [16, 16, 16, 16] }
    alFrame.bindings = { 'layout.gap': 'gap-md', 'layout.padding.0': 'gap-md' }

    const blockedFrame = node('frame', 260, 0, 200, 120)
    blockedFrame.bindings = { width: 'size-w' }

    const plainRect = node('rectangle', 500, 0, 80, 80)

    for (const item of [alFrame, blockedFrame, plainRect]) doc.nodes[item.id] = item
    doc.pages[0].children = [alFrame.id, blockedFrame.id, plainRect.id]

    const editor = makeEditor(doc)
    editor.select([alFrame.id])
    editor.autoLayout('vertical')
    expect(editor.state.doc.nodes[alFrame.id].layout?.mode).toBe('vertical')
    expect(editor.state.doc.nodes[alFrame.id].bindings?.['layout.gap']).toBe('gap-md')
    editor.autoLayout('grid')
    expect(editor.state.doc.nodes[alFrame.id].layout?.mode).toBe('grid')

    // Variable chip renders single-row wrapper around capsule + unbind button
    await act(async () => {
      root.render(<PendingEditContext.Provider value={editor}><LayoutPanel editor={editor} node={editor.state.doc.nodes[alFrame.id]} ids={[alFrame.id]} uiMode="figma" embedded /></PendingEditContext.Provider>)
    })
    const boundRow = mount.querySelector('[data-variable-path="layout.gap"] .property-variable-bound')
    expect(boundRow).not.toBeNull()
    expect(boundRow?.querySelector('.variable-capsule')).not.toBeNull()
    expect(boundRow?.querySelector('.variable-unbind-btn')).not.toBeNull()

    // Triggering a layout error on blockedFrame shows localized message and clears when switching selection to plainRect
    editor.select([blockedFrame.id])
    await act(async () => {
      root.render(<PendingEditContext.Provider value={editor}><LayoutPanel editor={editor} node={editor.state.doc.nodes[blockedFrame.id]} ids={[blockedFrame.id]} uiMode="figma" embedded /></PendingEditContext.Provider>)
    })
    const vertRadio = mount.querySelector<HTMLButtonElement>('button[role="radio"][aria-label="纵向布局"]')!
    await act(async () => { vertRadio.click() })
    const alert = mount.querySelector('[role="alert"]')
    expect(alert?.textContent).toContain('绑定的几何属性')

    editor.select([plainRect.id])
    await act(async () => {
      root.render(<PendingEditContext.Provider value={editor}><LayoutPanel editor={editor} node={editor.state.doc.nodes[plainRect.id]} ids={[plainRect.id]} uiMode="figma" embedded /></PendingEditContext.Provider>)
    })
    expect(mount.querySelector('[role="alert"]')).toBeNull()
  })

  test('toggling Individual padding off preserves asymmetric padding and shows Mixed; double-clicking 3x3 alignment toggles space-between', async () => {
    const doc = blank('Padding & alignment')
    const frame = node('frame', 0, 0, 240, 120)
    frame.layout = { ...defaultLayout(), mode: 'horizontal', padding: [10, 20, 30, 40], justify: 'unsafe-center' }
    doc.nodes[frame.id] = frame
    doc.pages[0].children = [frame.id]

    const editor = makeEditor(doc)
    editor.select([frame.id])
    await act(async () => {
      root.render(<PendingEditContext.Provider value={editor}><Inspector editor={editor} /></PendingEditContext.Provider>)
    })

    const toggle = mount.querySelector<HTMLButtonElement>('[data-testid="toggle-individual-padding"]')!
    expect(toggle.getAttribute('aria-pressed')).toBe('true')
    await act(async () => { toggle.click() })
    expect(toggle.getAttribute('aria-pressed')).toBe('false')
    // Document padding MUST remain [10, 20, 30, 40] untouched!
    expect(editor.state.doc.nodes[frame.id].layout?.padding).toEqual([10, 20, 30, 40])
    const horizInput = mount.querySelector<HTMLInputElement>('input[aria-label="水平内边距"]')!
    const vertInput = mount.querySelector<HTMLInputElement>('input[aria-label="垂直内边距"]')!
    expect(horizInput.value).toBe('混合')
    expect(vertInput.value).toBe('混合')

    // Double-clicking 3x3 alignment pad toggles space-between (Auto)
    const centerAlign = mount.querySelector<HTMLButtonElement>('.align-pad button[aria-label="居中 居中"]')!
    await act(async () => {
      centerAlign.dispatchEvent(new MouseEvent('dblclick', { bubbles: true, cancelable: true }))
    })
    expect(editor.state.doc.nodes[frame.id].layout?.justify).toBe('space-between')
  })

  test('padding=0 insets pink padding handles strictly inside the frame border so resize edge midpoints remain unobstructed', async () => {
    const doc = blank('Zero padding handle')
    const frame = node('frame', 0, 0, 240, 120)
    frame.layout = { ...defaultLayout(), mode: 'horizontal', padding: [0, 0, 0, 0] }
    doc.nodes[frame.id] = frame
    doc.pages[0].children = [frame.id]

    const editor = makeEditor(doc)
    editor.select([frame.id])
    await act(async () => {
      root.render(
        <PendingEditContext.Provider value={editor}>
          <CanvasLayoutHandles editor={editor} view={{ x: 0, y: 0, zoom: 1 }} size={{ width: 800, height: 600 }} visible />
        </PendingEditContext.Provider>,
      )
    })

    const rightHitRect = mount.querySelector<SVGRectElement>('[data-testid="layout-handle-right"] rect')!
    const rectX = Number(rightHitRect.getAttribute('x'))
    const rectW = Number(rightHitRect.getAttribute('width'))
    // Right frame border is at x=240 (resize edge hit band is [236, 244]); handle hit rect must end strictly left of 236!
    expect(rectX + rectW).toBeLessThanOrEqual(235)
  })

  test('Constraints crosshair highlights and clicks horizontal/vertical center independently and hides constraints for multi-selected section children', async () => {
    const doc = blank('Constraints crosshair')
    const frame = node('frame', 0, 0, 300, 200)
    const child = node('rectangle', 50, 50, 80, 40)
    child.constraints = { horizontal: 'center', vertical: 'end' }
    frame.children = [child.id]

    const sec = node('section', 400, 0, 300, 200)
    const s1 = node('rectangle', 20, 20, 60, 40)
    const s2 = node('rectangle', 100, 20, 60, 40)
    sec.children = [s1.id, s2.id]
    for (const item of [frame, child, sec, s1, s2]) doc.nodes[item.id] = item
    doc.pages[0].children = [frame.id, sec.id]

    const editor = makeEditor(doc)
    editor.select([child.id])
    await act(async () => {
      root.render(<PendingEditContext.Provider value={editor}><Inspector editor={editor} /></PendingEditContext.Provider>)
    })

    const hCenter = mount.querySelector<HTMLButtonElement>('[data-testid="constraint-center-horizontal"]')!
    const vCenter = mount.querySelector<HTMLButtonElement>('[data-testid="constraint-center-vertical"]')!
    const dotCenter = mount.querySelector<HTMLButtonElement>('.constraint-box .edge-center')!
    expect(hCenter.getAttribute('aria-pressed')).toBe('true')
    expect(vCenter.getAttribute('aria-pressed')).toBe('false')
    expect(dotCenter.getAttribute('aria-pressed')).toBe('mixed')

    // Click left edge then horizontal center: vertical='end' MUST remain preserved!
    await act(async () => { mount.querySelector<HTMLButtonElement>('.constraint-box .edge-left')!.click() })
    expect(editor.state.doc.nodes[child.id].constraints).toMatchObject({ horizontal: 'start', vertical: 'end' })
    await act(async () => { hCenter.click() })
    expect(editor.state.doc.nodes[child.id].constraints).toMatchObject({ horizontal: 'center', vertical: 'end' })

    // Click right edge then vertical center: horizontal='end' MUST remain preserved!
    await act(async () => { mount.querySelector<HTMLButtonElement>('.constraint-box .edge-right')!.click() })
    await act(async () => { vCenter.click() })
    expect(editor.state.doc.nodes[child.id].constraints).toMatchObject({ horizontal: 'end', vertical: 'center' })

    // Multi-selected children inside a section hide Constraints
    editor.select([s1.id, s2.id])
    await act(async () => {
      root.render(
        <PendingEditContext.Provider value={editor}>
          <MultiSelectionInspector editor={editor} nodes={[editor.state.doc.nodes[s1.id], editor.state.doc.nodes[s2.id]]} />
        </PendingEditContext.Provider>,
      )
    })
    expect(mount.textContent).not.toContain('父画板尺寸约束')
  })
})

describe('#5035 Prototype interaction popover, flow starting points, and overlay default target', () => {
  test('switching popover action to open-link keeps popover open for URL editing and closing clears selectedLinkId so Backspace does not delete interaction', async () => {
    const doc = blank('Proto popover')
    doc.schemaVersion = 4
    const f1 = node('frame', 40, 60, 180, 180)
    f1.name = 'Screen1'
    const f2 = node('frame', 340, 60, 180, 180)
    f2.name = 'Screen2'
    const extra = node('rectangle', 40, 280, 80, 40)
    extra.name = 'DeletableBox'
    doc.nodes[f1.id] = f1
    doc.nodes[f2.id] = f2
    doc.nodes[extra.id] = extra
    doc.pages[0].children = [f1.id, f2.id, extra.id]
    doc.prototype = { interactions: { [f1.id]: [{ trigger: 'click', actions: [{ kind: 'navigate', target: f2.id }] }] } }

    const editor = makeEditor(doc)
    setPrototypeTab('prototype')
    await act(async () => { root.render(<Canvas editor={editor} />) })

    const hitPath = mount.querySelector<SVGPathElement>('[data-testid="prototype-link"] path')!
    expect(hitPath).not.toBeNull()
    await act(async () => { pointer(hitPath, 'pointerdown', 280, 150) })
    const popover = () => mount.querySelector<HTMLElement>('[data-testid="prototype-interaction-popover"]')
    expect(popover()).not.toBeNull()

    // Switch action to open-link via AppSelect
    const actionTrigger = popover()!.querySelector<HTMLButtonElement>('button[aria-label="动作"]')!
    await act(async () => { actionTrigger.click() })
    const openLinkOpt = [...document.querySelectorAll<HTMLElement>('.app-select-menu [role="option"]')]
      .find(el => el.textContent?.includes('打开链接'))!
    expect(openLinkOpt).toBeDefined()
    await act(async () => { openLinkOpt.click() })

    // Popover MUST stay open and expose URL input!
    expect(popover()).not.toBeNull()
    const urlInput = popover()!.querySelector<HTMLInputElement>('input[type="url"]')!
    expect(urlInput).not.toBeNull()
    await act(async () => { setInputValue(urlInput, 'https://futureox.dev') })
    // Draft-first URL commits on Enter/blur as one undoable edit.
    expect(editor.state.doc.prototype?.interactions[f1.id]?.[0]?.actions[0]?.url).toBe('https://example.com')
    await act(async () => { urlInput.blur() })
    expect(editor.state.doc.prototype?.interactions[f1.id]?.[0]?.actions[0]).toMatchObject({
      kind: 'open-link',
      url: 'https://futureox.dev',
    })

    // Close popover, select DeletableBox, press Backspace -> deletes DeletableBox, NOT the open-link interaction!
    const closeBtn = popover()!.querySelector<HTMLButtonElement>('button[aria-label="关闭"]')!
    await act(async () => { closeBtn.click() })
    expect(popover()).toBeNull()

    await act(async () => { editor.select([extra.id]) })
    const canvasHost = mount.querySelector<HTMLElement>('[data-testid="canvas"]')!
    canvasHost.focus()
    await act(async () => {
      canvasHost.dispatchEvent(new KeyboardEvent('keydown', { key: 'Backspace', bubbles: true, cancelable: true }))
    })
    expect(editor.state.doc.nodes[extra.id]).toBeUndefined()
    expect(editor.state.doc.prototype?.interactions[f1.id]?.[0]?.actions[0]).toMatchObject({
      kind: 'open-link',
      url: 'https://futureox.dev',
    })
  })

  test('forbids componentSet from being added as a Flow Starting Point', async () => {
    const doc = blank('Flow start compSet')
    doc.schemaVersion = 4
    const compSetFrame = node('frame', 0, 0, 260, 160)
    compSetFrame.name = 'ProtoCompSet'
    compSetFrame.componentSet = true
    const compSetSec = node('section', 300, 0, 260, 160)
    compSetSec.componentSet = true
    doc.nodes[compSetFrame.id] = compSetFrame
    doc.nodes[compSetSec.id] = compSetSec
    doc.pages[0].children = [compSetFrame.id, compSetSec.id]

    expect(outerPrototypeFrame(doc, compSetFrame.id)).toBeUndefined()
    expect(outerPrototypeFrame(doc, compSetSec.id)).toBeUndefined()
    expect(topLevelPrototypeTargets(doc, doc.pages[0].id)).toEqual([])
    expect(() => addPrototypeFlow(doc, doc.pages[0].id, compSetFrame.id)).toThrow()

    const editor = makeEditor(doc)
    editor.select([compSetFrame.id])
    await act(async () => {
      root.render(
        <PendingEditContext.Provider value={editor}>
          <PrototypeFlowsPanel editor={editor} doc={editor.state.doc} pageId={doc.pages[0].id} selection={[compSetFrame.id]} onPreview={() => {}} />
        </PendingEditContext.Provider>,
      )
    })
    const addBtn = [...mount.querySelectorAll<HTMLButtonElement>('button')].find(btn => btn.textContent?.includes('添加流程起点'))!
    expect(addBtn.disabled).toBe(true)
  })

  test.each([false,true])('#5035/#7196 scroll target available=%s: valid targets commit and targetless actions reject atomically', async (hasTarget) => {
    const doc = blank('Overlay default target')
    doc.schemaVersion = 4
    const screen1 = node('frame', 0, 0, 300, 400)
    screen1.name = 'ProtoScreen1'
    const btn = node('rectangle', 20, 20, 100, 40)
    btn.name = 'ProtoTriggerBtn'
    const modal = node('frame', 360, 0, 240, 180)
    modal.name = 'OverlayModal'
    const sibling = node('rectangle', 20, 300, 100, 40)
    sibling.name = 'Independent scroll target'
    screen1.children = hasTarget ? [btn.id, sibling.id] : [btn.id]
    for (const item of [screen1, btn, modal, ...(hasTarget ? [sibling] : [])]) doc.nodes[item.id] = item
    doc.pages[0].children = [screen1.id, modal.id]
    doc.prototype = { interactions: { [btn.id]: [{ trigger: 'click', actions: [{ kind: 'navigate', target: modal.id }] }] } }

    const editor = makeEditor(doc)
    editor.select([btn.id])
    await act(async () => {
      root.render(<PendingEditContext.Provider value={editor}><DesignTools editor={editor} initialTab="prototype" onClose={() => {}} embedded /></PendingEditContext.Provider>)
    })
    expect(mount.querySelector('select[aria-label="交互动作"]')).toBeNull()
    const actionSelect = () => mount.querySelector<HTMLButtonElement>('button[role="combobox"][aria-label="交互动作"]')!
    for (const kind of ['overlay', 'swap-with', 'swap-overlay', 'scroll-to'] as const) {
      const before = JSON.stringify(editor.authoredDocument)
      await act(async () => { actionSelect().click() })
      await act(async () => {
        document.querySelector<HTMLButtonElement>(`[role="listbox"] [role="option"][data-value="${kind}"]`)!.click()
      })
      const actObj = editor.state.doc.prototype?.interactions[btn.id]?.[0]?.actions[0]
      if (kind === 'scroll-to' && !hasTarget) {
        expect(actionSelect().dataset.value).toBe('swap-overlay')
        expect(actObj?.kind).toBe('swap-overlay')
        expect(JSON.stringify(editor.authoredDocument)).toBe(before)
        expect(mount.querySelector('[role=alert]')?.textContent).toBeTruthy()
      } else {
        expect(actionSelect().dataset.value).toBe(kind)
        expect(actObj?.kind).toBe(kind)
        expect(actObj?.target).not.toBe(btn.id)
        if (kind === 'scroll-to') expect(actObj?.target).toBe(sibling.id)
      }
    }
  })
})

describe('#5039 CSS Grid, Scale tool K, Layer Shift-Click / Enter, and Multi-Selection padding', () => {
  test('CSS Grid shows span/empty-cell controls for auto-layout child, keeps grid-remove-row clickable above rotate-corner-3, and preserves hug rows on row divider double-click', async () => {
    const doc = blank('CSS Grid')
    doc.schemaVersion = 38
    const grid = node('frame', 40, 40, 320, 240)
    grid.layout = { ...defaultLayout(), mode: 'grid', columns: 2, gridRows: [{ mode: 'hug' }, { mode: 'hug' }], fillRows: false }
    const alCard = node('frame', 0, 0, 140, 80)
    alCard.name = 'GridALCard'
    alCard.layout = { ...defaultLayout(), mode: 'horizontal', padding: [8, 8, 8, 8] }
    grid.children = [alCard.id]
    doc.nodes[grid.id] = grid
    doc.nodes[alCard.id] = alCard
    doc.pages[0].children = [grid.id]

    const editor = makeEditor(doc)
    // 1. Selecting auto-layout child inside Grid STILL shows span & empty-cell controls
    editor.select([alCard.id])
    await act(async () => {
      root.render(
        <PendingEditContext.Provider value={editor}>
          <CanvasLayoutHandles editor={editor} view={{ x: 0, y: 0, zoom: 1 }} size={{ width: 800, height: 600 }} visible />
        </PendingEditContext.Provider>,
      )
    })
    expect(mount.querySelector('[data-testid="grid-span-col-controls"]')).not.toBeNull()
    expect(mount.querySelector('[data-testid="grid-span-row-controls"]')).not.toBeNull()
    expect(mount.querySelectorAll('[data-testid="grid-empty-cell"]').length).toBeGreaterThan(0)

    // 2. Selecting Grid container: grid-row-header-controls positioned clear of bottom-left rotate-corner-3, CSS enables pointer-events:auto + z-index:16
    editor.select([grid.id])
    await act(async () => {
      root.render(
        <PendingEditContext.Provider value={editor}>
          <CanvasLayoutHandles editor={editor} view={{ x: 0, y: 0, zoom: 1 }} size={{ width: 800, height: 600 }} visible />
        </PendingEditContext.Provider>,
      )
    })
    const rowHeader = mount.querySelector<HTMLDivElement>('[data-testid="grid-row-header-controls"]')!
    expect(rowHeader.style.transform).toContain('44px') // bottomLeft.x(40) + 4, clear of rotate-corner-3 (x <= 40)
    const stylesCss = readFileSync(new URL('./styles.css', import.meta.url), 'utf8')
    expect(stylesCss).toContain('.grid-track-header-controls,.grid-span-control{pointer-events:auto;z-index:16;')

    // 3. Double-clicking row divider preserves hug rows when fillRows is false
    const rowDivider = mount.querySelector<SVGGElement>('[data-testid="grid-row-divider-0"]')!
    expect(rowDivider).not.toBeNull()
    await act(async () => {
      rowDivider.dispatchEvent(new MouseEvent('dblclick', { bubbles: true, cancelable: true }))
    })
    expect(editor.state.doc.nodes[grid.id].layout?.gridRows).toEqual([{ mode: 'hug' }, { mode: 'hug' }])
  })

  test('Scale tool (K) dragging corner handle across opposite anchor on both axes never commits negative matrix [-1, 0, 0, -1]', async () => {
    const doc = blank('Scale tool K')
    const box = node('rectangle', 240, 220, 120, 120)
    box.name = 'ScaleBox'
    doc.nodes[box.id] = box
    doc.pages[0].children = [box.id]

    const editor = makeEditor(doc)
    editor.select([box.id])
    editor.set({ tool: 'scale' })
    await act(async () => { root.render(<Canvas editor={editor} />) })

    const corner = mount.querySelector<Element>('[data-testid="resize-2"]')!
    expect(corner).not.toBeNull()
    const canvasHost = mount.querySelector<HTMLElement>('[data-testid="canvas"]')!
    await act(async () => {
      pointer(corner, 'pointerdown', 360, 340)
      pointer(canvasHost, 'pointermove', 120, 100)
      pointer(canvasHost, 'pointerup', 120, 100)
    })

    const t = editor.state.doc.nodes[box.id].transform
    expect(t[0]).toBeGreaterThan(0)
    expect(t[3]).toBeGreaterThan(0)
  })

  test('Layers Shift+Click filters out descendants of selected ancestors, and Enter on treeitem keeps focus in layer tree', async () => {
    const doc = blank('Shift-click & Enter')
    const frameA = node('frame', 0, 0, 200, 160)
    frameA.name = 'RangeFrameA'
    const child1 = node('rectangle', 10, 10, 40, 40)
    child1.name = 'RangeChild1'
    const child2 = node('rectangle', 60, 10, 40, 40)
    child2.name = 'RangeChild2'
    const below = node('rectangle', 0, 200, 100, 60)
    below.name = 'BelowSibling'
    frameA.children = [child1.id, child2.id]
    for (const item of [frameA, child1, child2, below]) doc.nodes[item.id] = item
    doc.pages[0].children = [below.id, frameA.id]

    const parents = new Map<string, string>([
      [frameA.id, doc.pages[0].id],
      [child1.id, frameA.id],
      [child2.id, frameA.id],
      [below.id, doc.pages[0].id],
    ])
    expect(layerSelection([frameA.id, child2.id, child1.id, below.id], [frameA.id], below.id, frameA.id, { range: true, parents }))
      .toEqual([frameA.id, below.id])

    const editor = makeEditor(doc)
    // Add a fake canvas element so we can verify Enter does NOT steal focus to it!
    const fakeCanvas = document.createElement('div')
    fakeCanvas.dataset.testid = 'canvas'
    fakeCanvas.tabIndex = 0
    document.body.append(fakeCanvas)
    try {
      await act(async () => {
        root.render(<PendingEditContext.Provider value={editor}><Layers editor={editor} showPages={false} /></PendingEditContext.Provider>)
      })
      // Expand RangeFrameA so its children are visible rows
      const disclosure = mount.querySelector<HTMLButtonElement>(`[data-testid="layer-${frameA.id}"] button.disclosure`)!
      await act(async () => { disclosure.click() })
      expect(mount.querySelector(`[data-testid="layer-${child1.id}"]`)).not.toBeNull()

      const frameRow = mount.querySelector<HTMLElement>(`[data-testid="layer-${frameA.id}"]`)!
      const belowRow = mount.querySelector<HTMLElement>(`[data-testid="layer-${below.id}"]`)!
      await act(async () => { frameRow.click() })
      await act(async () => {
        belowRow.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, shiftKey: true }))
      })
      expect(editor.state.selection).toEqual([frameA.id, below.id])

      // Press Enter on focused treeitem -> focus must NOT jump to [data-testid="canvas"]
      belowRow.focus()
      await act(async () => {
        belowRow.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }))
      })
      expect(document.activeElement).not.toBe(fakeCanvas)
    } finally {
      fakeCanvas.remove()
    }
  })

  test('MultiSelectionLayoutControls clamps negative horizontal/vertical padding to 0 without throwing', async () => {
    const doc = blank('Multi-select padding')
    const f1 = node('frame', 0, 0, 120, 80)
    f1.layout = { ...defaultLayout(), mode: 'horizontal', padding: [12, 16, 12, 16] }
    const f2 = node('frame', 160, 0, 120, 80)
    f2.layout = { ...defaultLayout(), mode: 'horizontal', padding: [12, 24, 12, 24] }
    doc.nodes[f1.id] = f1
    doc.nodes[f2.id] = f2
    doc.pages[0].children = [f1.id, f2.id]

    const editor = makeEditor(doc)
    editor.select([f1.id, f2.id])
    await act(async () => {
      root.render(
        <PendingEditContext.Provider value={editor}>
          <MultiSelectionInspector editor={editor} nodes={[editor.state.doc.nodes[f1.id], editor.state.doc.nodes[f2.id]]} />
        </PendingEditContext.Provider>,
      )
    })

    // Mixed horizontal padding (-10 -> clamped to 0)
    const horiz = mount.querySelector<HTMLInputElement>('input[aria-label="水平内边距"]')!
    await act(async () => { setInputValue(horiz, '-10') })
    await act(async () => {
      horiz.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }))
    })
    expect(editor.state.doc.nodes[f1.id].layout?.padding).toEqual([12, 0, 12, 0])
    expect(editor.state.doc.nodes[f2.id].layout?.padding).toEqual([12, 0, 12, 0])

    // Shared vertical padding (-10 -> clamped to 0)
    const vert = mount.querySelector<HTMLInputElement>('input[aria-label="垂直内边距"]')!
    await act(async () => { setInputValue(vert, '-10') })
    await act(async () => {
      vert.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }))
    })
    expect(editor.state.doc.nodes[f1.id].layout?.padding).toEqual([0, 0, 0, 0])
    expect(editor.state.doc.nodes[f2.id].layout?.padding).toEqual([0, 0, 0, 0])
  })
})
