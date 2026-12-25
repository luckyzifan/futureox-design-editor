// @vitest-environment jsdom
// Mounted Canvas, CanvasLayoutHandles, CanvasSmartSelection, CanvasSelectionFloatingActions,
// LayoutGuidePanel, and canvas-guide-index regressions for #6594
// (jsdom + mocked KernelSurface presentation; not packaged Electron GPU acceptance).
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { Canvas } from './Canvas'
import { installCanvasGestureDom } from './canvas-gesture-test-dom'
import { canvasGuideIndexKey, canvasGuideIndexMatches, createCanvasGuideIndex } from './canvas-guide-index'
import * as smartGuides from './canvas-smart-guides'
import { CanvasLayoutHandles } from './CanvasLayoutHandles'
import { CanvasSelectionFloatingActions } from './CanvasSelectionFloatingActions'
import { CanvasSmartSelection } from './CanvasSmartSelection'
import type { Drag } from './canvas-types'
import { Editor } from './engine'
import { resetFigmaDevMode, setFigmaDevMode } from './figma-dev-mode'
import { setFigmaDrawMode } from './figma-toolbelt'
import { scene } from './geometry'
import { interfacePreference } from './interface-preference'
import { LayoutGuidePanel } from './LayoutGuidePanel'
import { blank, defaultLayout, defaultLayoutGrid, defaultSizing, node, type DesignDocument, type DesignNode } from './model'
import { PendingEditContext } from './pending-edit-context'
import { shortcutPreference } from './shortcut-preference'

vi.mock('./kernel/Surface', async () => {
  const { useLayoutEffect } = await import('react')
  return {
    KernelSurface(props: import('./kernel/Surface').SurfaceProps) {
      useLayoutEffect(() => {
        props.onPresentation?.({
          ...props,
          epoch: props.presentationEpoch ?? 0,
          pixelRatio: 1,
          managed: false,
          computeBackend: 'cpu',
        })
      }, [props.document, props.pageId, props.view, props.width, props.height, props.presentationEpoch, props.onPresentation])
      return <div data-testid="surface-boundary" />
    },
  }
})

let gestureDom: ReturnType<typeof installCanvasGestureDom>
let root: Root
let mount: HTMLDivElement
let editor: Editor
let errors: unknown[][]

beforeEach(() => {
  gestureDom = installCanvasGestureDom()
  gestureDom.dom.window.Element.prototype.setPointerCapture = () => {}
  gestureDom.dom.window.Element.prototype.releasePointerCapture = () => {}
  gestureDom.dom.window.Element.prototype.hasPointerCapture = () => false
  errors = []
  const origError = console.error.bind(console)
  vi.spyOn(console, 'error').mockImplementation((...args) => {
    errors.push(args)
    origError(...args)
  })
  localStorage.clear()
  interfacePreference.reset()
  interfacePreference.set({ uiMode: 'figma', locale: 'zh-CN' })
  shortcutPreference.set('figma-like')
  resetFigmaDevMode()
  setFigmaDrawMode(false)
  editor = new Editor(blank('Issue 6594'))
  editor.set({ view: { x: 0, y: 0, zoom: 1 }, snap: true, snapPixels: false, pixelGrid: false })
  mount = document.createElement('div')
  document.body.append(mount)
  root = createRoot(mount)
})

afterEach(async () => {
  await act(async () => root.unmount())
  editor.dispose()
  interfacePreference.reset()
  resetFigmaDevMode()
  setFigmaDrawMode(false)
  document.body.replaceChildren()
  gestureDom.dom.window.close()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  expect(errors).toEqual([])
})

const canvasHost = (): HTMLElement => {
  const el = mount.querySelector<HTMLElement>('[data-testid="canvas"]')
  if (!el) throw new Error('canvas host not mounted')
  return el
}

function dispatchPointer(
  type: 'pointerdown' | 'pointermove' | 'pointerup',
  x: number,
  y: number,
  target: EventTarget,
  extra: Partial<MouseEventInit> = {},
) {
  const event = new gestureDom.dom.window.MouseEvent(type, {
    bubbles: true,
    cancelable: true,
    button: 0,
    buttons: type === 'pointerup' ? 0 : 1,
    clientX: x,
    clientY: y,
    ...extra,
  })
  Object.defineProperties(event, {
    pointerId: { value: 1 },
    pointerType: { value: 'mouse' },
    isPrimary: { value: true },
  })
  target.dispatchEvent(event)
}

function makeDoc(nodes: DesignNode[], roots: string[]): DesignDocument {
  const doc = blank('Issue 6594')
  doc.schemaVersion = 38
  doc.nodes = Object.fromEntries(nodes.map(n => [n.id, n]))
  doc.pages[0].children = roots
  return doc
}

async function mountCanvas(doc: DesignDocument) {
  await act(async () => {
    editor.load(doc)
    editor.set({ view: { x: 0, y: 0, zoom: 1 }, snap: true, snapPixels: false, pixelGrid: false })
    root.render(
      <PendingEditContext.Provider value={editor}>
        <Canvas editor={editor} />
      </PendingEditContext.Provider>,
    )
    for (let i = 0; i < 8; i++) await Promise.resolve()
  })
  canvasHost().focus()
}

describe('#6594 Problem 1: Figma Dev Mode suppresses editable floating canvas controls', () => {
  test('CSS Grid frame, Grid child, Auto-Layout frame, Smart Selection, and Component Set floating controls vanish in Dev Mode', async () => {
    const gridFrame = node('frame', 20, 20, 240, 180)
    gridFrame.name = 'GridFrame'
    gridFrame.layout = {
      ...defaultLayout(),
      mode: 'grid',
      columns: 2,
      gridColumns: [{ mode: 'flex', value: 1 }, { mode: 'flex', value: 1 }],
      gridRows: [{ mode: 'flex', value: 1 }, { mode: 'flex', value: 1 }],
      padding: [12, 12, 12, 12],
      gap: 8,
    }
    const gridCell = node('rectangle', 12, 12, 80, 60)
    gridCell.name = 'GridCellA'
    gridCell.sizing = { ...defaultSizing(), columnStart: 1, rowStart: 1, columnSpan: 1, rowSpan: 1 }
    gridFrame.children = [gridCell.id]

    const alFrame = node('frame', 300, 20, 200, 100)
    alFrame.name = 'ALFrame'
    alFrame.layout = { ...defaultLayout(), mode: 'horizontal', padding: [10, 10, 10, 10], gap: 12 }
    const alA = node('rectangle', 10, 10, 40, 40)
    const alB = node('rectangle', 62, 10, 40, 40)
    alFrame.children = [alA.id, alB.id]

    const even1 = node('rectangle', 20, 260, 40, 40)
    const even2 = node('rectangle', 80, 260, 40, 40)
    const even3 = node('rectangle', 140, 260, 40, 40)

    const compSet = node('frame', 300, 240, 180, 120)
    compSet.name = 'DevCompSet'
    compSet.componentSet = true
    const variant = node('frame', 16, 16, 80, 40)
    variant.name = 'State=Default'
    variant.component = { variants: { State: 'Default' }, properties: {} }
    compSet.children = [variant.id]

    await mountCanvas(makeDoc(
      [gridFrame, gridCell, alFrame, alA, alB, even1, even2, even3, compSet, variant],
      [gridFrame.id, alFrame.id, even1.id, even2.id, even3.id, compSet.id],
    ))

    // 1. Grid frame: editable handles present in Design mode, gone in Dev Mode.
    await act(async () => editor.select([gridFrame.id]))
    expect(mount.querySelector('[data-testid="grid-add-col"]')).not.toBeNull()
    expect(mount.querySelector('[data-testid="grid-add-row"]')).not.toBeNull()
    expect(mount.querySelector('[data-testid="grid-col-divider-0"]')).not.toBeNull()
    expect(mount.querySelector('[data-testid="layout-handle-top"]')).not.toBeNull()

    await act(async () => setFigmaDevMode(true))
    expect(canvasHost().getAttribute('data-dev-mode')).toBe('on')
    expect(mount.querySelector('[data-testid="grid-add-col"]')).toBeNull()
    expect(mount.querySelector('[data-testid="grid-add-row"]')).toBeNull()
    expect(mount.querySelector('[data-testid="grid-col-divider-0"]')).toBeNull()
    expect(mount.querySelector('[data-testid^="layout-handle-"]')).toBeNull()

    // 2. Grid child: span controls present in Design mode, gone in Dev Mode.
    await act(async () => setFigmaDevMode(false))
    await act(async () => editor.select([gridCell.id]))
    expect(mount.querySelector('[data-testid="grid-span-col-inc"]')).not.toBeNull()
    expect(mount.querySelector('[data-testid="grid-span-row-inc"]')).not.toBeNull()
    await act(async () => setFigmaDevMode(true))
    expect(mount.querySelector('[data-testid^="grid-span-"]')).toBeNull()

    // 3. Auto-Layout frame: padding/gap handles and inline input gone in Dev Mode.
    await act(async () => setFigmaDevMode(false))
    await act(async () => editor.select([alFrame.id]))
    const alHandle = mount.querySelector('[data-testid="layout-handle-top"]')
    expect(alHandle).not.toBeNull()
    if (!alHandle) throw new Error('expected AL layout-handle-top')
    await act(async () => {
      dispatchPointer('pointerdown', 400, 25, alHandle)
      dispatchPointer('pointerup', 400, 25, alHandle)
    })
    expect(mount.querySelector('.layout-handle-input')).not.toBeNull()
    await act(async () => setFigmaDevMode(true))
    expect(mount.querySelector('[data-testid^="layout-handle-"]')).toBeNull()
    expect(mount.querySelector('.layout-handle-input')).toBeNull()

    // 4. Smart Selection: pink reorder dots and gap handles gone in Dev Mode.
    await act(async () => setFigmaDevMode(false))
    await act(async () => editor.select([even1.id, even2.id, even3.id]))
    await act(async () => {
      window.dispatchEvent(new gestureDom.dom.window.MouseEvent('pointermove', {
        bubbles: true,
        clientX: 100,
        clientY: 280,
        buttons: 0,
      }))
    })
    expect(mount.querySelectorAll('[data-testid="smart-reorder"]').length).toBe(3)
    expect(mount.querySelectorAll('[data-testid="smart-gap-x"]').length).toBe(2)
    await act(async () => setFigmaDevMode(true))
    expect(mount.querySelectorAll('[data-testid="smart-reorder"]').length).toBe(0)
    expect(mount.querySelectorAll('[data-testid="smart-gap-x"]').length).toBe(0)

    // 5. Component Set: floating Add Variant button gone in Dev Mode.
    await act(async () => setFigmaDevMode(false))
    await act(async () => editor.select([compSet.id]))
    expect(mount.querySelector('[data-testid="canvas-add-variant-btn"]')).not.toBeNull()
    await act(async () => setFigmaDevMode(true))
    expect(mount.querySelector('[data-testid="canvas-add-variant-btn"]')).toBeNull()
  })

  test('standalone CanvasLayoutHandles, CanvasSmartSelection, and CanvasSelectionFloatingActions self-guard Dev Mode and ancestor locks', async () => {
    const alFrame = node('frame', 10, 10, 180, 90)
    alFrame.layout = { ...defaultLayout(), mode: 'horizontal', padding: [8, 8, 8, 8], gap: 8 }
    const childA = node('rectangle', 8, 8, 40, 40)
    const childB = node('rectangle', 56, 8, 40, 40)
    alFrame.children = [childA.id, childB.id]

    const lockedParent = node('frame', 240, 10, 220, 160)
    lockedParent.locked = true
    const compSet = node('frame', 10, 10, 160, 100)
    compSet.componentSet = true
    const variant = node('frame', 10, 10, 60, 40)
    variant.component = { variants: { State: 'Default' }, properties: {} }
    compSet.children = [variant.id]
    lockedParent.children = [compSet.id]

    const r1 = node('rectangle', 10, 220, 40, 40)
    const r2 = node('rectangle', 70, 220, 40, 40)
    const r3 = node('rectangle', 130, 220, 40, 40)

    editor.load(makeDoc(
      [alFrame, childA, childB, lockedParent, compSet, variant, r1, r2, r3],
      [alFrame.id, lockedParent.id, r1.id, r2.id, r3.id],
    ))

    setFigmaDevMode(true)
    await act(async () => editor.select([alFrame.id]))
    await act(async () => {
      root.render(
        <PendingEditContext.Provider value={editor}>
          <CanvasLayoutHandles editor={editor} view={{ x: 0, y: 0, zoom: 1 }} size={{ width: 800, height: 600 }} visible uiMode="figma" />
        </PendingEditContext.Provider>,
      )
    })
    expect(mount.querySelector('.canvas-layout-handles')).toBeNull()

    await act(async () => editor.select([r1.id, r2.id, r3.id]))
    await act(async () => {
      root.render(
        <CanvasSmartSelection
          editor={editor}
          view={{ x: 0, y: 0, zoom: 1 }}
          size={{ width: 800, height: 600 }}
          entries={scene(editor.state.doc, editor.state.page)}
          visible
        />,
      )
    })
    expect(mount.querySelector('.canvas-smart-selection')).toBeNull()

    // Direct Dev Mode guard on CanvasSelectionFloatingActions.
    await act(async () => editor.select([compSet.id]))
    await act(async () => {
      root.render(
        <CanvasSelectionFloatingActions
          editor={editor}
          node={editor.state.doc.nodes[compSet.id]}
          matrix={[1, 0, 0, 1, 250, 20]}
          uiMode="figma"
          locale="zh-CN"
          displayView={{ x: 0, y: 0, zoom: 1 }}
          size={{ width: 800, height: 600 }}
          onRestoreFocus={() => {}}
        />,
      )
    })
    expect(mount.querySelector('[data-testid="canvas-add-variant-btn"]')).toBeNull()

    // Ancestor-locked component set also hides Add Variant in Design mode.
    await act(async () => setFigmaDevMode(false))
    expect(mount.querySelector('[data-testid="canvas-add-variant-btn"]')).toBeNull()
  })
})

describe('#6594 Problem 2: LayoutGuidePanel checks ancestor lock via isEffectivelyLocked', () => {
  test('disables add, toggle visibility, remove, and fieldset controls for ancestor-locked frame in compact and full views', async () => {
    const lockedParent = node('frame', 0, 0, 320, 240)
    lockedParent.name = 'LockedParent'
    lockedParent.locked = true
    const childFrame = node('frame', 20, 20, 200, 140)
    childFrame.name = 'AncestorLockedGuideFrame'
    childFrame.locked = false
    childFrame.layoutGrids = [defaultLayoutGrid()]
    lockedParent.children = [childFrame.id]

    editor.load(makeDoc([lockedParent, childFrame], [lockedParent.id]))
    editor.select([childFrame.id])

    const renderPanel = async (compact: boolean) => {
      await act(async () => {
        root.render(
          <PendingEditContext.Provider value={editor}>
            <LayoutGuidePanel editor={editor} frame={editor.state.doc.nodes[childFrame.id]} ids={[childFrame.id]} compact={compact} />
          </PendingEditContext.Provider>,
        )
      })
    }

    // Compact (Figma) mode: add, eye toggle, and remove buttons must be disabled.
    await renderPanel(true)
    const addCompact = mount.querySelector<HTMLButtonElement>('button[aria-label="添加布局辅助线"]')
    const toggleBtn = mount.querySelector<HTMLButtonElement>('button[aria-label^="显示布局网格"]')
    const removeBtn = mount.querySelector<HTMLButtonElement>('button[aria-label^="移除网格"]')
    expect(addCompact?.disabled).toBe(true)
    expect(toggleBtn?.disabled).toBe(true)
    expect(removeBtn?.disabled).toBe(true)

    // Non-compact mode: add button and layout-grid-editor fieldset must be disabled.
    await renderPanel(false)
    const addFull = mount.querySelector<HTMLButtonElement>('button[aria-label="添加布局网格"]')
    const fieldset = mount.querySelector<HTMLFieldSetElement>('fieldset[data-testid="layout-grid-editor"]')
    expect(addFull?.disabled).toBe(true)
    expect(fieldset?.disabled).toBe(true)

    // Unlocking the parent re-enables layout guide editing.
    await act(async () => {
      editor.change('解锁父级', d => { d.nodes[lockedParent.id].locked = false })
    })
    await renderPanel(true)
    expect(mount.querySelector<HTMLButtonElement>('button[aria-label="添加布局辅助线"]')?.disabled).toBe(false)
  })
})

describe('#6594 Problem 3: ensureGuideIndex cache key consistency avoids per-frame WASM rebuilds', () => {
  function sampleDrag(kind: Drag['kind'], ids: string[]): Drag {
    return {
      pointerId: 1,
      session: editor.sessionGeneration,
      page: editor.state.page,
      kind,
      start: { x: 0, y: 0 },
      screen: { x: 0, y: 0 },
      view: { x: 0, y: 0, zoom: 1 },
      ids,
      matrices: {},
      box: { x: 0, y: 0, width: 80, height: 60 },
      originSelection: ids,
    }
  }

  test('canvasGuideIndexKey matches createCanvasGuideIndex for move/resize/scale, undefined rulers, and Sketch sketchGuides=false', () => {
    const a = node('rectangle', 20, 20, 80, 60)
    const b = node('rectangle', 160, 20, 80, 60)
    editor.load(makeDoc([a, b], [a.id, b.id]))
    const entries = scene(editor.state.doc, editor.state.page)

    // Default state has rulers === undefined.
    expect(editor.state.rulers).toBeUndefined()
    for (const kind of ['move', 'resize', 'scale'] as const) {
      const drag = sampleDrag(kind, [a.id])
      const created = { drag, ...createCanvasGuideIndex(editor, entries, drag, 'figma') }
      const key = canvasGuideIndexKey(editor, drag, 'figma')
      expect(created.spacing).toBe(true)
      expect(key.spacing).toBe(true)
      expect(created.rulers).toBe(false)
      expect(key.rulers).toBe(false)
      expect(canvasGuideIndexMatches(created, drag, key)).toBe(true)
      created.index?.free()
    }

    // Sketch mode with rulers enabled but sketchGuides disabled.
    interfacePreference.set({ uiMode: 'sketch', sketchGuides: false })
    editor.set({ rulers: true })
    const sketchDrag = sampleDrag('move', [a.id])
    const sketchCreated = { drag: sketchDrag, ...createCanvasGuideIndex(editor, entries, sketchDrag, 'sketch') }
    const sketchKey = canvasGuideIndexKey(editor, sketchDrag, 'sketch')
    expect(sketchCreated.rulers).toBe(false)
    expect(sketchKey.rulers).toBe(false)
    expect(canvasGuideIndexMatches(sketchCreated, sketchDrag, sketchKey)).toBe(true)

    // Toggling sketchGuides to true invalidates the cache key once.
    interfacePreference.set({ uiMode: 'sketch', sketchGuides: true })
    const toggledKey = canvasGuideIndexKey(editor, sketchDrag, 'sketch')
    expect(toggledKey.rulers).toBe(true)
    expect(canvasGuideIndexMatches(sketchCreated, sketchDrag, toggledKey)).toBe(false)
    sketchCreated.index?.free()
  })

  test('mounted Canvas builds SmartGuidesIndex only once across multiple pointermove frames of move and resize drags', async () => {
    const spy = vi.spyOn(smartGuides, 'createSmartGuidesIndex')
    const a = node('rectangle', 40, 40, 80, 60)
    const b = node('rectangle', 220, 40, 80, 60)
    await mountCanvas(makeDoc([a, b], [a.id, b.id]))
    await act(async () => editor.select([a.id]))
    expect(editor.state.rulers).toBeUndefined()

    // Multi-frame move drag with default undefined rulers.
    spy.mockClear()
    await act(async () => {
      dispatchPointer('pointerdown', 80, 70, canvasHost())
      dispatchPointer('pointermove', 92, 70, canvasHost())
      dispatchPointer('pointermove', 104, 70, canvasHost())
      dispatchPointer('pointermove', 116, 70, canvasHost())
      dispatchPointer('pointermove', 128, 70, canvasHost())
      dispatchPointer('pointerup', 128, 70, canvasHost())
    })
    expect(spy).toHaveBeenCalledTimes(1)

    // Multi-frame resize drag.
    spy.mockClear()
    const edgeHandle = mount.querySelector('[data-testid="resize-edge-1"]')
    expect(edgeHandle).not.toBeNull()
    if (!edgeHandle) throw new Error('expected resize-edge-1')
    await act(async () => {
      dispatchPointer('pointerdown', 168, 70, edgeHandle)
      dispatchPointer('pointermove', 178, 70, canvasHost())
      dispatchPointer('pointermove', 188, 70, canvasHost())
      dispatchPointer('pointermove', 198, 70, canvasHost())
      dispatchPointer('pointerup', 198, 70, canvasHost())
    })
    expect(spy).toHaveBeenCalledTimes(1)
  })
})
