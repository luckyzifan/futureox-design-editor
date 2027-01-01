// @vitest-environment jsdom
// Round-19 regression suite covering #7469, #7468, #7467, #7464, #7463, #7461.
// Uses real Rust WASM Editor + validateDocument + jsdom UI rendering.
import { readFile } from 'node:fs/promises'
import path from 'node:path'
import { act, useSyncExternalStore } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeAll, beforeEach, describe, expect, test, vi } from 'vitest'
import { pose } from './animation'
import { BitmapEditOverlay } from './BitmapEditOverlay'
import {
  bitmapEditSnapshot,
  bytesToPngDataUrl,
  closeBitmapEdit,
  encodeRgbaToPngBytes,
  requestBitmapEdit,
} from './bitmap-pixel-edit'
import {
  canConvertSelectionToSlot,
  canConvertSlotToFrame,
  canConvertToSlot,
  canResetSlot,
  canWrapInNewSlot,
  convertSelectionToSlot,
  convertSlotToFrame,
  findDeclaredSlot,
  resetSelectionSlot,
  slotCommandReason,
  wrapSelectionInNewSlot,
} from './component-slot-commands'
import { assignSlot, declareSlot } from './component-slots'
import { insertInstance, stampKeys } from './components'
import { emptySystem } from './design-system'
import { Editor } from './engine'
import { convertFigmaContainerType } from './figma-container-commands'
import { apply, worldMatrix } from './geometry'
import {
  flipImageTransform,
  imageFrameSize,
  materializedImageTransform,
  rotateImageTransform,
} from './image-crop'
import {
  applyImageFillMode,
  canFillNodeWithPlacedImage,
  cancelImageCropEdit,
  clearPlaceImageQueue,
  closeImageCrop,
  fillNodeWithPlacedImage,
  imageCropSnapshot,
  imageFillMode,
  requestImageCrop,
} from './image-editing'
import { interfacePreference } from './interface-preference'
import { initializePicking } from './kernel/picking'
import { LayerFindPanel } from './LayerFindPanel'
import { closeLayerFind, requestLayerFind } from './layer-find-session'
import {
  blank,
  defaultLayout,
  defaultTextStyle,
  node,
  paint,
  uid,
  validateDocument,
  type DesignDocument,
  type Matrix,
  type Paint,
} from './model'
import { MultiSelectionInspector } from './MultiSelectionInspector'
import { PendingEditContext } from './pending-edit-context'
import { querySelection } from './selection-queries'
import { changeSketchContainerType, convertPageGroupsToFrames } from './sketch-container-commands'
import {
  applySketchGrid,
  bindMakeGridDialog,
  canMakeSketchGrid,
  requestMakeGrid,
  type MakeGridTarget,
} from './sketch-make-grid'
import { readSketchNodeBinding, setSketchNodeBinding } from './sketch-node-bindings'
import {
  applySketchRotateCopies,
  canRotateCopies,
  rotateCopiesTarget,
} from './sketch-rotate-copies'
import { readSliceIncludedLayerIds, setSliceLayerMode } from './slice-export-layers'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const PNG_1X1 = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO7+fX8AAAAASUVORK5CYII='

const editors: Editor[] = []
const roots: Root[] = []

function newEditor(doc = blank('r19g test')) {
  const editor = new Editor(doc)
  editors.push(editor)
  return editor
}

function mount(element: React.ReactNode) {
  const host = document.createElement('div')
  document.body.append(host)
  const root = createRoot(host)
  roots.push(root)
  return {
    host,
    render: (next: React.ReactNode = element) => act(async () => { root.render(next) }),
  }
}

function MultiInspectorHarness({ editor, ids }: { editor: Editor; ids: string[] }) {
  const { doc } = useSyncExternalStore(editor.subscribe, editor.panelSnapshot)
  const nodes = ids.map(id => doc.nodes[id]).filter(Boolean)
  return (
    <PendingEditContext.Provider value={editor}>
      <MultiSelectionInspector editor={editor} nodes={nodes} />
    </PendingEditContext.Provider>
  )
}

function commitInputValue(input: HTMLInputElement, nextValue: string) {
  act(() => {
    input.focus()
    const descriptor = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')
    descriptor?.set?.call(input, nextValue)
    input.dispatchEvent(new Event('input', { bubbles: true }))
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }))
    input.blur()
  })
}

function setInputText(input: HTMLInputElement, nextValue: string) {
  act(() => {
    input.focus()
    const descriptor = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')
    descriptor?.set?.call(input, nextValue)
    input.dispatchEvent(new Event('input', { bubbles: true }))
  })
}

function addProtectedPages(doc: DesignDocument) {
  const libPage = { id: uid(), name: 'External Lib', children: [] as string[], background: '#ffffff' }
  const internalPage = { id: uid(), name: 'Internal', children: [] as string[], background: '#ffffff' }
  const auxPage = { id: uid(), name: 'Auxiliary', children: [] as string[], background: '#ffffff' }
  doc.pages.push(libPage, internalPage, auxPage)
  if (doc.schemaVersion < 4) doc.schemaVersion = 4
  const system = (doc.designSystem ??= emptySystem())
  system.libraries['ext-lib'] = {
    name: 'External Library',
    version: 1,
    digest: 'ext-lib-digest',
    pageId: libPage.id,
    componentIds: [],
    nodeMap: {},
  }
  system.sketchContainers = {
    ...system.sketchContainers,
    figDocument: { source: 'figma', internalPages: [internalPage.id] },
    sketchAuxiliaryPages: { [auxPage.id]: auxPage.name },
  }
  return { libPage, internalPage, auxPage }
}

function makePaddedPng(width: number, height: number, inset: number) {
  const data = new Uint8ClampedArray(width * height * 4)
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const inside = x >= inset && x < width - inset && y >= inset && y < height - inset
      data.set(inside ? [36, 130, 240, 255] : [0, 0, 0, 0], (y * width + x) * 4)
    }
  }
  return {
    buffer: { width, height, data },
    uri: bytesToPngDataUrl(encodeRgbaToPngBytes(data, width, height)),
  }
}

beforeAll(async () => {
  await initializePicking({
    wasm: new Uint8Array(
      await readFile(path.resolve(process.cwd(), 'public/kernel/design_kernel_bg.wasm')),
    ),
    font: new Uint8Array(
      await readFile(path.resolve(process.cwd(), 'public/fonts/NotoSansSC.ttf')),
    ),
  })
})

beforeEach(() => {
  if (!globalThis.ResizeObserver) {
    Object.defineProperty(globalThis, 'ResizeObserver', {
      configurable: true,
      writable: true,
      value: class { observe() {} disconnect() {} },
    })
  }
  if (!window.matchMedia) {
    Object.defineProperty(window, 'matchMedia', {
      configurable: true,
      value: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }),
    })
  }
  localStorage.clear()
  interfacePreference.reset()
})

afterEach(async () => {
  for (const root of roots.splice(0)) await act(async () => root.unmount())
  for (const editor of editors.splice(0)) {
    cancelImageCropEdit(editor)
    editor.dispose()
  }
  closeImageCrop()
  closeBitmapEdit()
  closeLayerFind()
  clearPlaceImageQueue()
  document.body.replaceChildren()
  interfacePreference.reset()
  localStorage.clear()
  vi.restoreAllMocks()
})

describe('#7469 Sketch Make Grid & Rotate Copies', () => {
  test('blocks Make Grid and Rotate Copies on external library, internal, and Sketch auxiliary pages', () => {
    interfacePreference.set({ uiMode: 'sketch', locale: 'en' })
    const doc = blank('Protected Grid/Rotate')
    const { libPage, internalPage, auxPage } = addProtectedPages(doc)
    const protectedPages = [libPage, internalPage, auxPage]
    const rects = protectedPages.map(page => {
      const r = node('rectangle', 20, 20, 40, 40)
      doc.nodes[r.id] = r
      page.children.push(r.id)
      return { page, rect: r }
    })
    const editor = newEditor(doc)
    for (const { page, rect } of rects) {
      expect(editor.switchPage(page.id)).toBe(true)
      editor.select([rect.id])
      expect(canMakeSketchGrid(editor)).toBe(false)
      expect(canRotateCopies(editor)).toBe(false)
      expect(rotateCopiesTarget(editor)).toBeNull()
      let opened: MakeGridTarget | undefined
      const unbind = bindMakeGridDialog(editor, t => { opened = t })
      requestMakeGrid(editor)
      unbind()
      expect(opened).toBeUndefined()
      expect(editor.state.doc.pages.find(p => p.id === page.id)?.children).toHaveLength(1)
    }
    expect(() => validateDocument(editor.state.doc)).not.toThrow()
  })

  test('Make Grid 1x3 on a mask:true layer unifies into a single mask wrapper and preserves metadata', () => {
    interfacePreference.set({ uiMode: 'sketch', locale: 'en' })
    const doc = blank('Mask Grid')
    doc.schemaVersion = 10
    const maskRect = node('rectangle', 40, 40, 50, 50)
    maskRect.name = 'Hero Mask'
    maskRect.mask = true
    maskRect.maskType = 'shape'
    const exportId = uid()
    maskRect.exportSettings = [{ id: exportId, format: 'png', scale: 2, suffix: '@2x' }]
    const clipped = node('rectangle', 30, 30, 180, 120)
    clipped.fills = [paint('#3b82f6')]
    const slice = node('slice', 20, 20, 200, 140)
    doc.nodes = { [maskRect.id]: maskRect, [clipped.id]: clipped, [slice.id]: slice }
    doc.pages[0].children = [maskRect.id, clipped.id, slice.id]
    setSliceLayerMode(doc, slice, 2, [maskRect.id])
    doc.reviews = [
      {
        id: uid(),
        pageId: doc.pages[0].id,
        nodeId: maskRect.id,
        kind: 'comment',
        position: { x: 10, y: 12 },
        resolved: false,
        messages: [{ id: uid(), author: 'Tester', text: 'Keep comment', createdAt: 1 }],
      },
    ]
    const editor = newEditor(doc)
    const before = editor.state.doc
    editor.select([maskRect.id])
    let target: MakeGridTarget | undefined
    const unbind = bindMakeGridDialog(editor, t => { target = t })
    requestMakeGrid(editor)
    unbind()
    expect(target).toBeDefined()
    expect(applySketchGrid(editor, target!, { rows: 1, columns: 3, gapX: 10, gapY: 10 })?.status).toBe('committed')

    const after = editor.state.doc
    const pageChildren = after.pages[0].children
    const maskSiblings = pageChildren.filter(id => after.nodes[id]?.mask)
    expect(maskSiblings).toHaveLength(1)
    const wrapper = after.nodes[maskSiblings[0]]
    expect(wrapper.booleanOperation).toBe('union')
    expect(wrapper.children).toHaveLength(3)
    expect(wrapper.children.every(id => !after.nodes[id].mask)).toBe(true)
    expect(wrapper.exportSettings).toEqual([{ id: exportId, format: 'png', scale: 2, suffix: '@2x' }])
    expect(after.nodes[maskRect.id].exportSettings).toBeUndefined()
    expect(after.reviews?.every(r => r.nodeId === wrapper.id)).toBe(true)
    expect(readSliceIncludedLayerIds(after, after.nodes[slice.id])).toEqual([wrapper.id])
    expect(() => validateDocument(after)).not.toThrow()

    editor.undo()
    expect(editor.state.doc).toEqual(before)
  })

  test('Make Grid with negative gap inside a freeform Section expands left/top and rebases children', () => {
    interfacePreference.set({ uiMode: 'sketch', locale: 'en' })
    const doc = blank('Negative Gap Section')
    const section = node('section', 300, 200, 200, 200)
    const child = node('rectangle', 50, 50, 40, 40)
    section.children = [child.id]
    doc.nodes = { [section.id]: section, [child.id]: child }
    doc.pages[0].children = [section.id]
    const editor = newEditor(doc)
    editor.select([child.id])

    let target: MakeGridTarget | undefined
    const unbind = bindMakeGridDialog(editor, t => { target = t })
    requestMakeGrid(editor)
    unbind()
    expect(target).toBeDefined()
    expect(applySketchGrid(editor, target!, { rows: 2, columns: 2, gapX: -120, gapY: -120 })?.status).toBe('committed')

    const after = editor.state.doc
    const updatedSection = after.nodes[section.id]
    expect(updatedSection.transform[4]).toBeLessThan(300)
    expect(updatedSection.transform[5]).toBeLessThan(200)
    expect(updatedSection.width).toBeGreaterThan(200)
    expect(updatedSection.height).toBeGreaterThan(200)
    expect(updatedSection.children).toHaveLength(4)
    for (const cid of updatedSection.children) {
      const c = after.nodes[cid]
      expect(c.transform[4]).toBeGreaterThanOrEqual(0)
      expect(c.transform[5]).toBeGreaterThanOrEqual(0)
      expect(c.transform[4] + c.width).toBeLessThanOrEqual(updatedSection.width + 1e-6)
      expect(c.transform[5] + c.height).toBeLessThanOrEqual(updatedSection.height + 1e-6)
    }
    // Original child kept its exact world origin (350, 250).
    const origWorld = apply(worldMatrix(after, child.id), { x: 0, y: 0 })
    expect(origWorld.x).toBeCloseTo(350, 5)
    expect(origWorld.y).toBeCloseTo(250, 5)
    expect(() => validateDocument(after)).not.toThrow()
  })

  test('Rotate Copies on mask:true preserves exportSettings and migrates reviews and slice references', () => {
    interfacePreference.set({ uiMode: 'sketch', locale: 'en' })
    const doc = blank('Rotate Mask Meta')
    doc.schemaVersion = 10
    const maskRect = node('rectangle', 100, 100, 60, 40)
    maskRect.name = 'Petal Mask'
    maskRect.mask = true
    maskRect.maskType = 'shape'
    const exportId = uid()
    maskRect.exportSettings = [{ id: exportId, format: 'svg', scale: 1, suffix: '' }]
    const slice = node('slice', 50, 50, 200, 200)
    doc.nodes = { [maskRect.id]: maskRect, [slice.id]: slice }
    doc.pages[0].children = [maskRect.id, slice.id]
    setSliceLayerMode(doc, slice, 2, [maskRect.id])
    doc.reviews = [
      {
        id: uid(),
        pageId: doc.pages[0].id,
        nodeId: maskRect.id,
        kind: 'comment',
        position: { x: 20, y: 15 },
        resolved: false,
        messages: [{ id: uid(), author: 'A', text: 'Review on mask', createdAt: 1 }],
      },
      {
        id: uid(),
        pageId: doc.pages[0].id,
        nodeId: maskRect.id,
        kind: 'annotation',
        position: { x: 5, y: 5 },
        resolved: false,
        messages: [{ id: uid(), author: 'A', text: 'Spec note', createdAt: 2 }],
      },
    ]
    const editor = newEditor(doc)
    const before = editor.state.doc
    editor.select([maskRect.id])
    const target = rotateCopiesTarget(editor)
    expect(target).not.toBeNull()
    expect(applySketchRotateCopies(editor, target!, 2)?.status).toBe('committed')

    const after = editor.state.doc
    const wrapperId = editor.state.selection[0]
    const wrapper = after.nodes[wrapperId]
    expect(wrapper.booleanOperation).toBe('union')
    expect(wrapper.mask).toBe(true)
    expect(wrapper.exportSettings).toEqual([{ id: exportId, format: 'svg', scale: 1, suffix: '' }])
    expect(after.nodes[maskRect.id].exportSettings).toBeUndefined()
    // Original comment and annotation both migrated to wrapper; no buried copy annotations leaked.
    expect(after.reviews).toHaveLength(2)
    expect(after.reviews?.every(r => r.nodeId === wrapperId)).toBe(true)
    expect(readSliceIncludedLayerIds(after, after.nodes[slice.id])).toEqual([wrapperId])
    expect(() => validateDocument(after)).not.toThrow()

    editor.undo()
    expect(editor.state.doc).toEqual(before)
  })
})

describe('#7468 Figma & Sketch Container Conversion Commands', () => {
  test('blocks container conversions on external library, internal, and Sketch auxiliary pages', () => {
    const doc = blank('Protected Containers')
    const { libPage, internalPage, auxPage } = addProtectedPages(doc)
    const items = [libPage, internalPage, auxPage].map(page => {
      const f = node('frame', 10, 10, 100, 100)
      const g = node('group', 130, 10, 80, 80)
      const c = node('rectangle', 0, 0, 40, 40)
      g.children = [c.id]
      doc.nodes[f.id] = f
      doc.nodes[g.id] = g
      doc.nodes[c.id] = c
      page.children.push(f.id, g.id)
      return { page, frame: f, group: g }
    })
    const editor = newEditor(doc)
    for (const { page, frame, group } of items) {
      expect(editor.switchPage(page.id)).toBe(true)
      interfacePreference.set({ uiMode: 'figma', locale: 'en' })
      editor.select([frame.id])
      convertFigmaContainerType(editor, 'group')
      expect(editor.state.doc.nodes[frame.id].kind).toBe('frame')

      interfacePreference.set({ uiMode: 'sketch', locale: 'en' })
      editor.select([group.id])
      changeSketchContainerType(editor, 'frame')
      expect(editor.state.doc.nodes[group.id].kind).toBe('group')
      expect(convertPageGroupsToFrames(editor)).toBe(false)
      expect(editor.state.doc.nodes[group.id].kind).toBe('group')
    }
  })

  test('frame -> section clears overlay and prototype viewport bindings in both Figma and Sketch', () => {
    const bindingKeys = [
      'sketchOverlay',
      'sketchPrototypeViewport',
      'sketchPrototypePaging',
      'figOverlayFrameSettings',
      'prototypeDevicePreset',
      'prototypeOverlayBackdrop',
    ] as const
    const doc = blank('Frame Overlay Bindings')
    const figFrame = node('frame', 20, 20, 200, 200)
    const skFrame = node('frame', 260, 20, 200, 200)
    doc.nodes = { [figFrame.id]: figFrame, [skFrame.id]: skFrame }
    doc.pages[0].children = [figFrame.id, skFrame.id]
    for (const target of [figFrame, skFrame]) {
      setSketchNodeBinding(doc, target, 'sketchOverlay', 'true')
      setSketchNodeBinding(doc, target, 'sketchPrototypeViewport', '390x844')
      setSketchNodeBinding(doc, target, 'sketchPrototypePaging', 'true')
      setSketchNodeBinding(doc, target, 'figOverlayFrameSettings', '{"position":"center"}')
      setSketchNodeBinding(doc, target, 'prototypeDevicePreset', 'iphone-15')
      setSketchNodeBinding(doc, target, 'prototypeOverlayBackdrop', 'rgba(0,0,0,0.4)')
    }
    const editor = newEditor(doc)

    interfacePreference.set({ uiMode: 'figma', locale: 'en' })
    editor.select([figFrame.id])
    convertFigmaContainerType(editor, 'section')
    const figSec = editor.state.doc.nodes[figFrame.id]
    expect(figSec.kind).toBe('section')
    for (const key of bindingKeys) {
      expect(readSketchNodeBinding(editor.state.doc, figSec, key)).toBeUndefined()
    }

    interfacePreference.set({ uiMode: 'sketch', locale: 'en' })
    editor.select([skFrame.id])
    changeSketchContainerType(editor, 'section')
    const skSec = editor.state.doc.nodes[skFrame.id]
    expect(skSec.kind).toBe('section')
    for (const key of bindingKeys) {
      expect(readSketchNodeBinding(editor.state.doc, skSec, key)).toBeUndefined()
    }
    expect(() => validateDocument(editor.state.doc)).not.toThrow()
  })

  test('convertFigmaContainerType atomically rejects mixed [lockedFrame, unlockedGroup] and rejects declared slots', () => {
    interfacePreference.set({ uiMode: 'figma', locale: 'en' })
    const doc = blank('Mixed Lock & Slot')
    const lockedFrame = node('frame', 0, 0, 100, 100)
    lockedFrame.locked = true
    const unlockedGroup = node('group', 140, 0, 80, 80)
    const child = node('rectangle', 0, 0, 40, 40)
    unlockedGroup.children = [child.id]

    const master = node('frame', 260, 0, 200, 160)
    master.component = { variants: {}, properties: {} }
    master.componentKey = '$root'
    const slotDecl = node('frame', 20, 20, 160, 100)
    slotDecl.componentKey = 'body'
    master.children = [slotDecl.id]
    doc.nodes = {
      [lockedFrame.id]: lockedFrame,
      [unlockedGroup.id]: unlockedGroup,
      [child.id]: child,
      [master.id]: master,
      [slotDecl.id]: slotDecl,
    }
    doc.pages[0].children = [lockedFrame.id, unlockedGroup.id, master.id]
    declareSlot(doc, slotDecl.id, 'Body', 'body')
    doc.schemaVersion = 15

    const editor = newEditor(doc)
    editor.select([lockedFrame.id, unlockedGroup.id])
    const beforeLocked = editor.state.doc
    convertFigmaContainerType(editor, 'frame')
    expect(editor.state.doc).toBe(beforeLocked)
    expect(editor.state.doc.nodes[unlockedGroup.id].kind).toBe('group')

    editor.select([slotDecl.id])
    const beforeSlot = editor.state.doc
    convertFigmaContainerType(editor, 'group')
    expect(editor.state.doc).toBe(beforeSlot)
    expect(editor.state.doc.nodes[slotDecl.id].kind).toBe('frame')
  })

  test('convertPageGroupsToFrames converts user groups inside instance.slotContents while skipping instanceOrigin groups', () => {
    interfacePreference.set({ uiMode: 'sketch', locale: 'en' })
    const doc = blank('Page Groups With Slot Contents')
    const master = node('frame', 0, 0, 220, 160)
    master.component = { variants: {}, properties: {} }
    master.componentKey = '$root'
    const slotBox = node('frame', 10, 10, 180, 100)
    slotBox.componentKey = 'slot'
    const inheritedGrp = node('group', 10, 120, 80, 30)
    inheritedGrp.componentKey = 'inherited-grp'
    const inheritedRect = node('rectangle', 0, 0, 40, 20)
    inheritedRect.componentKey = 'inherited-rect'
    inheritedGrp.children = [inheritedRect.id]
    master.children = [slotBox.id, inheritedGrp.id]

    const pageGrp = node('group', 300, 0, 80, 80)
    const pageRect = node('rectangle', 10, 10, 40, 40)
    pageGrp.children = [pageRect.id]

    const slotGrp = node('group', 400, 0, 60, 60)
    const slotRect = node('rectangle', 5, 5, 30, 30)
    slotGrp.children = [slotRect.id]

    doc.nodes = {
      [master.id]: master,
      [slotBox.id]: slotBox,
      [inheritedGrp.id]: inheritedGrp,
      [inheritedRect.id]: inheritedRect,
      [pageGrp.id]: pageGrp,
      [pageRect.id]: pageRect,
      [slotGrp.id]: slotGrp,
      [slotRect.id]: slotRect,
    }
    doc.pages[0].children = [master.id, pageGrp.id, slotGrp.id]
    stampKeys(doc, master.id)
    declareSlot(doc, slotBox.id, 'Slot', 'slot')
    doc.schemaVersion = 15
    const instId = insertInstance(doc, master.id, doc.pages[0].id, { x: 300, y: 120 })
    assignSlot(doc, instId, 'slot', [slotGrp.id])

    const editor = newEditor(doc)
    expect(convertPageGroupsToFrames(editor)).toBe(true)
    const after = editor.state.doc
    expect(after.nodes[pageGrp.id].kind).toBe('frame')
    expect(after.nodes[slotGrp.id].kind).toBe('frame')
    const derivedInherited = Object.values(after.nodes).find(
      n => n.instanceOrigin?.owner === instId && n.instanceOrigin.key === 'inherited-grp',
    )
    expect(derivedInherited?.kind).toBe('group')
    expect(() => validateDocument(after)).not.toThrow()
  })
})

describe('#7467 Component Slot Workflow Commands', () => {
  test('blocks all 4 slot commands on protected pages and reports read-only reason in slotCommandReason', () => {
    const doc = blank('Protected Slots')
    const { libPage } = addProtectedPages(doc)
    const master = node('frame', 20, 20, 220, 160)
    master.component = { variants: {}, properties: {} }
    master.componentKey = '$root'
    const boxA = node('frame', 10, 10, 80, 60)
    boxA.componentKey = 'boxA'
    const boxB = node('frame', 100, 10, 80, 60)
    boxB.componentKey = 'boxB'
    const rect = node('rectangle', 10, 90, 60, 40)
    rect.componentKey = 'rect'
    master.children = [boxA.id, boxB.id, rect.id]
    const inst = node('frame', 280, 20, 220, 160)
    inst.instance = { componentId: master.id, overrides: {}, propertyValues: {} }
    const content = node('rectangle', 520, 20, 40, 40)
    doc.nodes = {
      [master.id]: master,
      [boxA.id]: boxA,
      [boxB.id]: boxB,
      [rect.id]: rect,
      [inst.id]: inst,
      [content.id]: content,
    }
    libPage.children = [master.id, inst.id, content.id]
    declareSlot(doc, boxB.id, 'Box B', 'boxB')
    assignSlot(doc, inst.id, 'boxB', [content.id])
    doc.schemaVersion = 15

    const editor = newEditor(doc)
    expect(editor.switchPage(libPage.id)).toBe(true)

    editor.select([boxA.id])
    expect(canConvertToSlot(editor.state.doc, [boxA.id]).ok).toBe(false)
    expect(canConvertSelectionToSlot(editor)).toBe(false)
    expect(convertSelectionToSlot(editor)).toBe(false)
    expect(slotCommandReason('convert-to-slot', editor, 'zh-CN')).toBeTruthy()

    editor.select([rect.id])
    expect(canWrapInNewSlot(editor.state.doc, [rect.id]).ok).toBe(false)
    expect(wrapSelectionInNewSlot(editor)).toBe(false)

    editor.select([inst.id])
    expect(canResetSlot(editor.state.doc, [inst.id]).ok).toBe(false)
    expect(resetSelectionSlot(editor)).toBe(false)

    editor.select([boxB.id])
    expect(canConvertSlotToFrame(editor.state.doc, [boxB.id]).ok).toBe(false)
    expect(convertSlotToFrame(editor)).toBe(false)

    // Read-only editor on normal page returns explicit localized reasons.
    const roDoc = blank('ReadOnly Slot')
    const roMaster = node('frame', 0, 0, 200, 140)
    roMaster.component = { variants: {}, properties: {} }
    roMaster.componentKey = '$root'
    const roBox = node('frame', 10, 10, 80, 60)
    roBox.componentKey = 'roBox'
    roMaster.children = [roBox.id]
    roDoc.nodes = { [roMaster.id]: roMaster, [roBox.id]: roBox }
    roDoc.pages[0].children = [roMaster.id]
    const roEditor = newEditor(roDoc)
    roEditor.setMutationRestriction('read-only', 'Read-only test')
    roEditor.select([roBox.id])
    expect(canConvertSelectionToSlot(roEditor)).toBe(false)
    expect(slotCommandReason('convert-to-slot', roEditor, 'zh-CN')).toBeTruthy()
    expect(slotCommandReason('convert-to-slot', roEditor, 'en')).toBeTruthy()
    expect(slotCommandReason('reset-slot', roEditor, 'zh-CN')).toBeTruthy()
  })

  test('canResetSlot and resetSelectionSlot work when selecting a user-authored component instance inside an outer slot', () => {
    const doc = blank('Nested User Instance In Slot')
    const outerMaster = node('frame', 0, 0, 240, 180)
    outerMaster.component = { variants: {}, properties: {} }
    outerMaster.componentKey = '$root'
    const slotHostDef = node('frame', 20, 20, 200, 120)
    slotHostDef.componentKey = 'body'
    outerMaster.children = [slotHostDef.id]

    const badgeMaster = node('frame', 0, 240, 80, 40)
    badgeMaster.component = { variants: {}, properties: {} }
    badgeMaster.componentKey = '$root'

    doc.nodes = {
      [outerMaster.id]: outerMaster,
      [slotHostDef.id]: slotHostDef,
      [badgeMaster.id]: badgeMaster,
    }
    doc.pages[0].children = [outerMaster.id, badgeMaster.id]
    declareSlot(doc, slotHostDef.id, 'Body', 'body')
    doc.schemaVersion = 15

    const outerInstId = insertInstance(doc, outerMaster.id, doc.pages[0].id, { x: 300, y: 0 })
    const innerUserInstId = insertInstance(doc, badgeMaster.id, doc.pages[0].id, { x: 320, y: 20 })
    assignSlot(doc, outerInstId, 'body', [innerUserInstId])

    const editor = newEditor(doc)
    editor.select([innerUserInstId])
    const check = canResetSlot(editor.state.doc, [innerUserInstId], editor.parentMap())
    expect(check.ok).toBe(true)
    expect(resetSelectionSlot(editor)).toBe(true)
    expect(editor.state.doc.nodes[outerInstId].instance?.slotContents).toBeUndefined()
    expect(editor.state.doc.pages[0].children).toContain(innerUserInstId)
    expect(() => validateDocument(editor.state.doc)).not.toThrow()
  })

  test('convertSlotToFrame materializes group content bounds and preserves its own animation track; canConvertToSlot rejects mask:true', () => {
    const doc = blank('Group Slot To Frame & Mask Guard')
    const master = node('frame', 0, 0, 300, 240)
    master.component = { variants: {}, properties: {} }
    master.componentKey = '$root'
    const grpSlot = node('group', 10, 10, 100, 100)
    grpSlot.componentKey = 'grp-slot'
    const child = node('rectangle', 40, 30, 60, 50)
    child.componentKey = 'child'
    grpSlot.children = [child.id]

    const maskBox = node('frame', 160, 10, 80, 80)
    maskBox.mask = true
    maskBox.componentKey = 'mask-box'

    master.children = [grpSlot.id, maskBox.id]
    doc.nodes = { [master.id]: master, [grpSlot.id]: grpSlot, [child.id]: child, [maskBox.id]: maskBox }
    doc.pages[0].children = [master.id]
    declareSlot(doc, grpSlot.id, 'Group Slot', 'grpSlot')
    doc.animations = [{
      id: uid(),
      name: 'Motion',
      pageId: doc.pages[0].id,
      durationMs: 1000,
      delayMs: 0,
      repeat: 'once',
      tracks: [{
        nodeId: grpSlot.id,
        rotationTurns: 0,
        keyframes: [
          { timeMs: 0, value: pose(grpSlot), easing: { kind: 'linear' } },
          { timeMs: 1000, value: { ...pose(grpSlot), transform: [1, 0, 0, 1, 30, 20] }, easing: { kind: 'linear' } },
        ],
      }],
    }]
    doc.schemaVersion = 15

    const editor = newEditor(doc)
    // Mask container cannot become a slot.
    editor.select([maskBox.id])
    const maskCheck = canConvertToSlot(editor.state.doc, [maskBox.id], editor.parentMap())
    expect(maskCheck).toEqual({ ok: false, reason: 'mask' })
    expect(convertSelectionToSlot(editor)).toBe(false)
    expect(slotCommandReason('convert-to-slot', editor, 'en')).toBeTruthy()

    // Group slot -> frame materializes content bounds and migrates animation track.
    const before = editor.state.doc
    editor.select([grpSlot.id])
    expect(convertSlotToFrame(editor)).toBe(true)
    const after = editor.state.doc
    const frameNode = after.nodes[grpSlot.id]
    const childNode = after.nodes[child.id]
    expect(findDeclaredSlot(after, grpSlot.id)).toBeUndefined()
    expect(frameNode.kind).toBe('frame')
    expect([frameNode.transform[4], frameNode.transform[5], frameNode.width, frameNode.height]).toEqual([50, 40, 60, 50])
    expect([childNode.transform[4], childNode.transform[5]]).toEqual([0, 0])
    const track = after.animations?.[0]?.tracks.find(t => t.nodeId === grpSlot.id)
    expect(track).toBeDefined()
    expect(track?.keyframes[0].value.kind).toBe('frame')
    expect(track?.keyframes[0].value.width).toBe(60)
    expect(track?.keyframes[0].value.height).toBe(50)
    expect(track?.keyframes[0].value.transform[4]).toBe(50)
    expect(track?.keyframes[0].value.transform[5]).toBe(40)
    expect(() => validateDocument(after)).not.toThrow()

    editor.undo()
    expect(editor.state.doc).toEqual(before)
  })
})

describe('#7464 Image Fill Modes, BitmapEditOverlay Zero-Edit & Ancestor Lock Guards', () => {
  test('rotated 90° image toggling Fill <-> Fit recalculates cover/contain scale and flipped image does not lock in Crop', () => {
    const base: Paint = { ...paint('#ffffff'), kind: 'image', image: PNG_1X1, fit: 'cover' }
    const startCover = materializedImageTransform({ fit: 'cover' }, 200, 100, { width: 400, height: 200 })
    const rotatedCover = rotateImageTransform(startCover, 200, 100, true, 'cover')
    const coverSize = imageFrameSize(rotatedCover, 200, 100)
    expect(coverSize.width).toBeCloseTo(400, 4)
    expect(coverSize.height).toBeCloseTo(200, 4)

    const rotatedFillPaint: Paint = { ...base, fit: 'cover', transform: rotatedCover }
    const toFit = applyImageFillMode(rotatedFillPaint, 'fit')
    expect(toFit.fit).toBe('contain')
    expect(imageFillMode(toFit)).toBe('fit')
    const fitSize = imageFrameSize(toFit.transform!, 200, 100)
    expect(fitSize.width).toBeCloseTo(100, 4)
    expect(fitSize.height).toBeCloseTo(50, 4)

    const backFill = applyImageFillMode(toFit, 'fill')
    expect(backFill.fit).toBe('cover')
    expect(imageFillMode(backFill)).toBe('fill')
    const restoredSize = imageFrameSize(backFill.transform!, 200, 100)
    expect(restoredSize.width).toBeCloseTo(400, 4)
    expect(restoredSize.height).toBeCloseTo(200, 4)

    // Flipped image is not trapped in Crop mode.
    const identity: Matrix = [1, 0, 0, 1, 0, 0]
    const flippedH: Paint = { ...base, fit: 'cover', transform: flipImageTransform(identity, 200, 100, 'horizontal') }
    const flippedV: Paint = { ...base, fit: 'cover', transform: flipImageTransform(identity, 200, 100, 'vertical') }
    for (const flipped of [flippedH, flippedV]) {
      expect(imageFillMode(applyImageFillMode(flipped, 'fill'))).toBe('fill')
      expect(imageFillMode(applyImageFillMode(flipped, 'fit'))).toBe('fit')
    }
  })

  test('BitmapEditOverlay zero-edit Escape and Done do not trim transparent margins or pollute undo', async () => {
    interfacePreference.set({ uiMode: 'sketch', locale: 'zh-CN' })
    const { buffer, uri } = makePaddedPng(64, 64, 16)
    const doc = blank('Padded Icon')
    const icon = node('rectangle', 100, 100, 64, 64)
    const fill: Paint = { ...paint('#ffffff'), kind: 'image', image: uri, fit: 'cover' }
    icon.fills = [fill]
    doc.nodes = { [icon.id]: icon }
    doc.pages[0].children = [icon.id]
    const editor = newEditor(doc)
    editor.select([icon.id])
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null)

    // 1. Escape with zero edits
    expect(requestBitmapEdit(editor, icon.id, fill.id)).toBe(true)
    const mountedEsc = mount(
      <BitmapEditOverlay editor={editor} node={editor.state.doc.nodes[icon.id]} paintId={fill.id} imageUri={uri} initialBuffer={buffer} />,
    )
    await mountedEsc.render()
    await act(async () => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))
    })
    expect(bitmapEditSnapshot()).toBeNull()
    expect(editor.canUndo).toBe(false)
    expect(editor.state.doc.nodes[icon.id]).toMatchObject({ width: 64, height: 64 })
    expect(editor.state.doc.nodes[icon.id].transform.slice(4)).toEqual([100, 100])
    expect(editor.state.doc.nodes[icon.id].fills[0].fit).toBe('cover')

    // 2. Clicking Done with zero edits
    expect(requestBitmapEdit(editor, icon.id, fill.id)).toBe(true)
    const mountedDone = mount(
      <BitmapEditOverlay editor={editor} node={editor.state.doc.nodes[icon.id]} paintId={fill.id} imageUri={uri} initialBuffer={buffer} />,
    )
    await mountedDone.render()
    const doneBtn = [...document.body.querySelectorAll<HTMLButtonElement>('.bitmap-edit-overlay:not([inert]) button')].find(btn => btn.textContent?.trim() === '完成')
    expect(doneBtn).toBeTruthy()
    await act(async () => { doneBtn!.click() })
    expect(bitmapEditSnapshot()).toBeNull()
    expect(editor.canUndo).toBe(false)
    expect(editor.state.doc.nodes[icon.id]).toMatchObject({ width: 64, height: 64 })
    expect(editor.state.doc.nodes[icon.id].fills[0].fit).toBe('cover')
  })

  test('fillNodeWithPlacedImage and requestImageCrop reject shapes inside a locked ancestor', () => {
    const doc = blank('Locked Parent Image')
    const parent = node('frame', 0, 0, 200, 200)
    parent.locked = true
    const child = node('rectangle', 20, 20, 80, 80)
    const imgFill: Paint = { ...paint('#ffffff'), kind: 'image', image: PNG_1X1, fit: 'cover' }
    child.fills = [imgFill]
    parent.children = [child.id]
    doc.nodes = { [parent.id]: parent, [child.id]: child }
    doc.pages[0].children = [parent.id]

    const editor = newEditor(doc)
    expect(canFillNodeWithPlacedImage(editor.state.doc.nodes[child.id], editor.state.doc)).toBe(false)
    expect(fillNodeWithPlacedImage(editor, child.id, { uri: PNG_1X1, width: 100, height: 100, name: 'new.png' })).toBe(false)
    expect(requestImageCrop(editor, child.id, imgFill.id)).toBe(false)
    expect(imageCropSnapshot()).toBeNull()

    // Unlocking allows crop, then locking ancestor closes active crop session.
    editor.updateProperties([parent.id], { locked: false })
    expect(requestImageCrop(editor, child.id, imgFill.id)).toBe(true)
    expect(imageCropSnapshot()?.nodeId).toBe(child.id)
    editor.updateProperties([parent.id], { locked: true })
    expect(imageCropSnapshot()).toBeNull()
  })
})

describe('#7463 LayerFindPanel Replace & Select Same Text Properties', () => {
  test('Replace mode clears stale non-text type filters and Next/Prev steps through multi-occurrence matches within one text layer', async () => {
    interfacePreference.set({ uiMode: 'figma', locale: 'en' })
    const doc = blank('Find Replace Step')
    const frame = node('frame', 0, 0, 300, 200)
    frame.name = 'Buy Container'
    const multiText = node('text', 20, 20, 240, 40)
    multiText.name = 'Headline'
    multiText.text = 'Buy now, Buy fast'
    const secondText = node('text', 20, 80, 240, 40)
    secondText.name = 'Subtitle'
    secondText.text = 'Buy today'
    doc.nodes = { [frame.id]: frame, [multiText.id]: multiText, [secondText.id]: secondText }
    doc.pages[0].children = [frame.id, multiText.id, secondText.id]

    const editor = newEditor(doc)
    requestLayerFind(null, 'find')
    const mounted = mount(<LayerFindPanel editor={editor} generation={1} refocus={1} />)
    await mounted.render()

    const queryInput = mounted.host.querySelector<HTMLInputElement>('.layer-search input')!
    setInputText(queryInput, 'Buy')

    // Enable non-text Frame filter in Find mode.
    const filterBtn = mounted.host.querySelector<HTMLButtonElement>('button[aria-controls="layer-find-types"]')!
    await act(async () => { filterBtn.click() })
    const frameLabel = [...mounted.host.querySelectorAll('#layer-find-types label')].find(el => el.textContent?.includes('Frame'))
    expect(frameLabel).toBeTruthy()
    await act(async () => { frameLabel!.querySelector('input')!.click() })
    expect(mounted.host.querySelectorAll('button[role="option"]')).toHaveLength(1)

    // Switch to Replace mode: stale Frame filter must not zero out text matches.
    await act(async () => {
      mounted.host.querySelector<HTMLButtonElement>('button[data-find-mode="replace"]')!.click()
    })
    const rows = [...mounted.host.querySelectorAll<HTMLButtonElement>('button[role="option"]')]
    expect(rows.map(r => r.dataset.findId)).toEqual([secondText.id, multiText.id])

    // Select multiText ("Buy now, Buy fast") and verify intra-layer Next/Prev stepping.
    await act(async () => { rows.find(r => r.dataset.findId === multiText.id)!.click() })
    expect(editor.state.selection).toEqual([multiText.id])
    expect(mounted.host.querySelector('.layer-find-occurrence')?.getAttribute('data-find-occurrence')).toBe('1')

    const nextBtn = mounted.host.querySelector<HTMLButtonElement>('button[aria-label="Next result"]')!
    const prevBtn = mounted.host.querySelector<HTMLButtonElement>('button[aria-label="Previous result"]')!

    // Step to 2nd occurrence inside multiText without jumping to another layer.
    await act(async () => { nextBtn.click() })
    expect(editor.state.selection).toEqual([multiText.id])
    expect(mounted.host.querySelector('.layer-find-occurrence')?.getAttribute('data-find-occurrence')).toBe('2')

    // Type replacement without losing occurrence 2 cursor, then replace ONLY occurrence 2.
    const replaceInput = mounted.host.querySelector<HTMLInputElement>('.layer-find-replace input')!
    setInputText(replaceInput, 'Sell')
    expect(mounted.host.querySelector('.layer-find-occurrence')?.getAttribute('data-find-occurrence')).toBe('2')

    await act(async () => {
      mounted.host.querySelector<HTMLButtonElement>('button[data-find-action="replace"]')!.click()
    })
    expect(editor.state.doc.nodes[multiText.id].text).toBe('Buy now, Sell fast')

    // Undo and check Previous stepping from secondText back into multiText's last occurrence (Match 2/2).
    await act(async () => { editor.undo() })
    await act(async () => { rows.find(r => r.dataset.findId === multiText.id)!.click() })
    await act(async () => { nextBtn.click() }) // multiText match 2
    await act(async () => { nextBtn.click() }) // wraps to secondText
    expect(editor.state.selection).toEqual([secondText.id])
    await act(async () => { prevBtn.click() }) // back to multiText match 2
    expect(editor.state.selection).toEqual([multiText.id])
    expect(mounted.host.querySelector('.layer-find-occurrence')?.getAttribute('data-find-occurrence')).toBe('2')
    await act(async () => { prevBtn.click() }) // back to multiText match 1
    expect(editor.state.selection).toEqual([multiText.id])
    expect(mounted.host.querySelector('.layer-find-occurrence')?.getAttribute('data-find-occurrence')).toBe('1')
  })

  test('querySelection(text) normalizes auto lineHeight fallback ratio, distinguishes styleRefs.textStyle, and matches cross-mode fontSize variables', () => {
    const doc = blank('Select Same Text')
    doc.schemaVersion = 12
    const system = (doc.designSystem = emptySystem())
    system.collections.bp = { name: 'Breakpoint', modes: ['Desktop', 'Mobile'], defaultMode: 'Desktop' }
    system.activeModes.bp = 'Desktop'
    system.variables['var-font-size'] = {
      name: 'Body/Size',
      kind: 'number',
      collection: 'bp',
      values: { Desktop: 16, Mobile: 14 },
    }
    system.styles['heading-h1'] = {
      name: 'Heading / H1',
      kind: 'text',
      value: { ...defaultTextStyle(), fontSize: 16, lineHeight: 1.35, lineHeightAuto: true } as never,
    }

    const autoA = node('text', 0, 0, 120, 30)
    autoA.fontSize = 16
    autoA.textStyle = { ...defaultTextStyle(), lineHeightAuto: true, lineHeight: 1.35 }

    const autoB = node('text', 0, 40, 120, 30)
    autoB.fontSize = 16
    autoB.textStyle = { ...defaultTextStyle(), lineHeightAuto: true, lineHeight: 1.5 }

    const styled = node('text', 0, 80, 120, 30)
    styled.fontSize = 16
    styled.textStyle = { ...defaultTextStyle(), lineHeightAuto: true, lineHeight: 1.35 }
    styled.styleRefs = { textStyle: 'heading-h1' }

    const varDesk = node('text', 0, 120, 120, 30)
    varDesk.fontSize = 16
    varDesk.textStyle = { ...defaultTextStyle(), lineHeightAuto: true, lineHeight: 1.35 }
    varDesk.bindings = { fontSize: 'var-font-size' }

    const varMob = node('text', 0, 160, 120, 30)
    varMob.fontSize = 14
    varMob.textStyle = { ...defaultTextStyle(), lineHeightAuto: true, lineHeight: 1.4 }
    varMob.bindings = { fontSize: 'var-font-size' }

    doc.nodes = {
      [autoA.id]: autoA,
      [autoB.id]: autoB,
      [styled.id]: styled,
      [varDesk.id]: varDesk,
      [varMob.id]: varMob,
    }
    doc.pages[0].children = [autoA.id, autoB.id, styled.id, varDesk.id, varMob.id]

    const autoMatches = querySelection(doc, doc.pages[0].id, [autoA.id], 'text', 'figma')
    expect(autoMatches).toEqual([autoA.id, autoB.id])
    expect(autoMatches).not.toContain(styled.id)

    const varMatches = querySelection(doc, doc.pages[0].id, [varDesk.id], 'text', 'figma')
    expect(varMatches).toEqual([varDesk.id, varMob.id])
  })
})

describe('#7461 MultiSelectionInspector, LayoutControls & MultiStylePanel', () => {
  test('Figma multi-select line-height supports Auto/%/px, displays 24 across font sizes, accepts px/%/Auto inputs', async () => {
    interfacePreference.set({ uiMode: 'figma', locale: 'en' })
    const doc = blank('Multi Line Height')
    const t1 = node('text', 0, 0, 120, 30)
    t1.fontSize = 16
    t1.textStyle = { ...defaultTextStyle(), lineHeightAuto: false, lineHeightPixels: 24, lineHeight: 1.5 }
    const t2 = node('text', 0, 40, 120, 30)
    t2.fontSize = 12
    t2.textStyle = { ...defaultTextStyle(), lineHeightAuto: false, lineHeightPixels: 24, lineHeight: 2 }
    doc.nodes = { [t1.id]: t1, [t2.id]: t2 }
    doc.pages[0].children = [t1.id, t2.id]
    const editor = newEditor(doc)
    editor.select([t1.id, t2.id])

    const mounted = mount(<MultiInspectorHarness editor={editor} ids={[t1.id, t2.id]} />)
    await mounted.render()

    expect(mounted.host.querySelector('[data-testid="multi-line-height-mode"]')).not.toBeNull()
    const lhInput = () => mounted.host.querySelector<HTMLInputElement>('input[aria-label="Line height"]')!
    expect(lhInput().value).toBe('24')

    // Numeric pixel edit keeps lineHeightPixels intact.
    commitInputValue(lhInput(), '28')
    expect(editor.state.doc.nodes[t1.id].textStyle?.lineHeightPixels).toBe(28)
    expect(editor.state.doc.nodes[t2.id].textStyle?.lineHeightPixels).toBe(28)

    // Typing 150% switches to percent mode cleanly.
    commitInputValue(lhInput(), '150%')
    expect(editor.state.doc.nodes[t1.id].textStyle?.lineHeight).toBeCloseTo(1.5, 4)
    expect(editor.state.doc.nodes[t1.id].textStyle?.lineHeightPixels).toBeUndefined()
    expect(editor.state.doc.nodes[t2.id].textStyle?.lineHeight).toBeCloseTo(1.5, 4)

    // Typing Auto switches to lineHeightAuto: true.
    commitInputValue(lhInput(), 'Auto')
    expect(editor.state.doc.nodes[t1.id].textStyle?.lineHeightAuto).toBe(true)
    expect(editor.state.doc.nodes[t2.id].textStyle?.lineHeightAuto).toBe(true)
    expect(lhInput().value).toBe('Auto')

    // Typing 24px from Auto restores pixel line height.
    commitInputValue(lhInput(), '24px')
    expect(editor.state.doc.nodes[t1.id].textStyle?.lineHeightAuto).toBe(false)
    expect(editor.state.doc.nodes[t1.id].textStyle?.lineHeightPixels).toBe(24)
    expect(editor.state.doc.nodes[t2.id].textStyle?.lineHeightPixels).toBe(24)
  })

  test('Auto Layout space-between displays Auto and exits on numeric edit; mixed-axis 3x3 grid uses visual alignment', async () => {
    interfacePreference.set({ uiMode: 'figma', locale: 'en' })
    const doc = blank('Multi AutoLayout')
    const f1 = node('frame', 0, 0, 200, 80)
    f1.layout = { ...defaultLayout(), mode: 'horizontal', gap: 10, justify: 'space-between', align: 'start' }
    const f2 = node('frame', 0, 120, 200, 80)
    f2.layout = { ...defaultLayout(), mode: 'horizontal', gap: 10, justify: 'space-between', align: 'start' }
    doc.nodes = { [f1.id]: f1, [f2.id]: f2 }
    doc.pages[0].children = [f1.id, f2.id]
    const editor = newEditor(doc)
    editor.select([f1.id, f2.id])

    const mounted = mount(<MultiInspectorHarness editor={editor} ids={[f1.id, f2.id]} />)
    await mounted.render()

    const gapInput = () => mounted.host.querySelector<HTMLInputElement>('input[aria-label="Gap"]')!
    expect(gapInput().value).toBe('Auto')

    commitInputValue(gapInput(), '24')
    expect(editor.state.doc.nodes[f1.id].layout?.gap).toBe(24)
    expect(editor.state.doc.nodes[f1.id].layout?.justify).toBe('start')
    expect(editor.state.doc.nodes[f2.id].layout?.gap).toBe(24)
    expect(editor.state.doc.nodes[f2.id].layout?.justify).toBe('start')

    // Mixed-axis opposite visual alignment (Horizontal Left-Bottom + Vertical Right-Top) => 0 pressed cells.
    await act(async () => {
      editor.update([f1.id], n => { n.layout = { ...n.layout!, mode: 'horizontal', justify: 'start', align: 'end' } }, 'h-lb')
      editor.update([f2.id], n => { n.layout = { ...n.layout!, mode: 'vertical', justify: 'start', align: 'end' } }, 'v-rt')
    })
    const pressedLabels = () => [...mounted.host.querySelectorAll<HTMLButtonElement>('.align-pad button[aria-pressed="true"]')]
      .map(btn => btn.getAttribute('aria-label'))
    expect(pressedLabels()).toEqual([])

    // Mixed-axis matching visual Right-Top => Right Top pressed.
    await act(async () => {
      editor.update([f1.id], n => { n.layout = { ...n.layout!, mode: 'horizontal', justify: 'end', align: 'start' } }, 'h-rt')
    })
    expect(pressedLabels()).toEqual(['Right Top'])
  })

  test('multi-instance swap filters own ancestor master, transitive cycle masters, and hidden internal/auxiliary pages', async () => {
    interfacePreference.set({ uiMode: 'figma', locale: 'en' })
    const doc = blank('Multi Swap Cycle & Internal')
    const { internalPage, auxPage } = addProtectedPages(doc)

    const icon = node('frame', 0, 0, 24, 24)
    icon.name = 'Icon'
    icon.component = { variants: {}, properties: {} }
    icon.componentKey = '$root'

    const badge = node('frame', 40, 0, 24, 24)
    badge.name = 'Badge'
    badge.component = { variants: {}, properties: {} }
    badge.componentKey = '$root'

    const card = node('frame', 100, 0, 200, 100)
    card.name = 'CardMaster'
    card.component = { variants: {}, properties: {} }
    card.componentKey = '$root'

    const outer = node('frame', 340, 0, 260, 140)
    outer.name = 'OuterMaster'
    outer.component = { variants: {}, properties: {} }
    outer.componentKey = '$root'

    const internalComp = node('frame', 0, 0, 32, 32)
    internalComp.name = 'InternalComp'
    internalComp.component = { variants: {}, properties: {} }
    internalComp.componentKey = '$root'

    const auxComp = node('frame', 0, 0, 32, 32)
    auxComp.name = 'AuxComp'
    auxComp.component = { variants: {}, properties: {} }
    auxComp.componentKey = '$root'

    doc.nodes = {
      [icon.id]: icon,
      [badge.id]: badge,
      [card.id]: card,
      [outer.id]: outer,
      [internalComp.id]: internalComp,
      [auxComp.id]: auxComp,
    }
    doc.pages[0].children = [icon.id, badge.id, card.id, outer.id]
    internalPage.children = [internalComp.id]
    auxPage.children = [auxComp.id]

    const inst1 = insertInstance(doc, icon.id, doc.pages[0].id, { x: 10, y: 10 }, card.id)
    const inst2 = insertInstance(doc, icon.id, doc.pages[0].id, { x: 50, y: 10 }, card.id)
    insertInstance(doc, card.id, doc.pages[0].id, { x: 10, y: 10 }, outer.id)

    const editor = newEditor(doc)
    editor.select([inst1, inst2])
    const mounted = mount(<MultiInspectorHarness editor={editor} ids={[inst1, inst2]} />)
    await mounted.render()

    const trigger = mounted.host.querySelector<HTMLButtonElement>('[data-testid="multi-instance-swap-select"]')!
    await act(async () => { trigger.click() })
    const menu = document.body.querySelector<HTMLElement>('[data-testid="multi-instance-swap-menu"]')!
    const labels = [...menu.querySelectorAll<HTMLButtonElement>('[role="option"]')].map(opt => opt.textContent?.trim())
    expect(labels).toContain('Icon')
    expect(labels).toContain('Badge')
    expect(labels).not.toContain('CardMaster')
    expect(labels).not.toContain('OuterMaster')
    expect(labels).not.toContain('InternalComp')
    expect(labels).not.toContain('AuxComp')
  })

  test('MultiStylePanel 3D transform never mutates locked layers or children of locked ancestors', async () => {
    interfacePreference.set({ uiMode: 'figma', locale: 'en' })
    const doc = blank('Multi 3D Lock Guard')
    doc.schemaVersion = 25
    const basePose = () => ({
      rotateX: 0,
      rotateY: 0,
      rotateZ: 0,
      depth: 0,
      origin: [0.5, 0.5] as [number, number],
      backfaceVisible: true,
      visible: true,
    })
    const unlocked = node('rectangle', 0, 0, 80, 80)
    unlocked.spatial = { pose: basePose() }
    const locked = node('rectangle', 100, 0, 80, 80)
    locked.locked = true
    locked.spatial = { pose: basePose() }
    const lockedParent = node('frame', 200, 0, 120, 120)
    lockedParent.locked = true
    const childUnderLocked = node('rectangle', 10, 10, 80, 80)
    childUnderLocked.spatial = { pose: basePose() }
    lockedParent.children = [childUnderLocked.id]
    doc.nodes = {
      [unlocked.id]: unlocked,
      [locked.id]: locked,
      [lockedParent.id]: lockedParent,
      [childUnderLocked.id]: childUnderLocked,
    }
    doc.pages[0].children = [unlocked.id, locked.id, lockedParent.id]

    const editor = newEditor(doc)
    editor.select([unlocked.id, locked.id, childUnderLocked.id])
    const mounted = mount(<MultiInspectorHarness editor={editor} ids={[unlocked.id, locked.id, childUnderLocked.id]} />)
    await mounted.render()

    const rotX = mounted.host.querySelector<HTMLInputElement>('input[aria-label="3D rotation X °"]')!
    expect(rotX).not.toBeNull()
    commitInputValue(rotX, '45')

    expect(editor.state.doc.nodes[unlocked.id].spatial?.pose?.rotateX).toBe(45)
    expect(editor.state.doc.nodes[locked.id].spatial?.pose?.rotateX).toBe(0)
    expect(editor.state.doc.nodes[childUnderLocked.id].spatial?.pose?.rotateX).toBe(0)
    expect(() => validateDocument(editor.state.doc)).not.toThrow()
  })
})
