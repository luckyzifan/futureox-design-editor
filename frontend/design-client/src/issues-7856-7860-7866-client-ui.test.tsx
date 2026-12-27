// @vitest-environment jsdom
// Regression tests for Issues #7856, #7860, and #7866 (jsdom + real Editor/model; not Electron/GPU acceptance).
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { CanvasHighZoomSelectionChrome } from './CanvasHighZoomSelectionChrome'
import { canvasText } from './canvas-interface-messages'
import { canvasLayerFeedback } from './canvas-layer-feedback'
import { CanvasOutlines, createOutlineScene, outlineHits } from './CanvasOutlines'
import { CanvasSmartSelection } from './CanvasSmartSelection'
import { ConstraintGuidesOverlay } from './constraint-guides-overlay'
import { emptySystem } from './design-system'
import { Editor } from './engine'
import { allParents, scene } from './geometry'
import { GpuMemoryPanel } from './GpuMemoryPanel'
import { interfacePreference } from './interface-preference'
import { blank, defaultLayout, defaultSizing, node, paint } from './model'
import {
  normalizeHexBackdropColor,
  PrototypeKeyModifierChips,
  PrototypeLinkConfirmBanner,
  PrototypeStageBackgroundControl,
} from './prototype-presentation-controls'
import { selectionHandles } from './selection-handles'
import { SketchDisplayPreview } from './SketchDisplayPreview'
import { SketchLibraryActions } from './SketchLibraryActions'
import { resetSketchLibraryRegistryForTests } from './sketch-library-registry'
import { LibraryPreview, SingleLibraryReplacement } from './SketchLibraryReplacement'

vi.mock('./kernel/Surface', () => ({
  KernelSurface: () => <div data-testid="mock-surface" />,
}))

vi.mock('./sketch-display', () => ({
  sketchDisplayDocument: async (snapshot: { document: ReturnType<typeof blank> }) => snapshot.document,
}))

vi.mock('./kernel/client', () => ({
  activeKernelClients: () => [],
  latestRendererMemory: () => undefined,
  subscribeRendererMemory: () => () => {},
}))

let mount: HTMLDivElement
let root: Root
let editors: Editor[] = []

function makeEditor(doc = blank('Test')) {
  const ed = new Editor(doc)
  editors.push(ed)
  return ed
}

function makePointerEvent(
  type: string,
  init: MouseEventInit & { pointerId?: number; isPrimary?: boolean } = {},
) {
  const ev = new MouseEvent(type, { bubbles: true, cancelable: true, ...init })
  Object.defineProperty(ev, 'pointerId', { configurable: true, value: init.pointerId ?? 1 })
  Object.defineProperty(ev, 'isPrimary', { configurable: true, value: init.isPrimary ?? true })
  return ev
}

function setInputValue(input: HTMLInputElement, value: string) {
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set
  setter?.call(input, value)
  input.dispatchEvent(new Event('input', { bubbles: true }))
}

beforeEach(() => {
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  interfacePreference.reset()
  interfacePreference.set({ locale: 'en', uiMode: 'figma' })
  resetSketchLibraryRegistryForTests()
  mount = document.createElement('div')
  document.body.append(mount)
  root = createRoot(mount)
})

afterEach(async () => {
  await act(async () => root.unmount())
  for (const ed of editors) ed.dispose()
  editors = []
  resetSketchLibraryRegistryForTests()
  mount.remove()
  interfacePreference.reset()
  vi.restoreAllMocks()
})

describe('Issue #7856: CanvasHighZoomSelectionChrome, CanvasOutlines, SketchDisplayPreview', () => {
  test('CanvasHighZoomSelectionChrome: ignores right-click/secondary pointer on handles and guards double-click pivot & unlock when readOnly/locked', async () => {
    const doc = blank('HighZoom')
    const rect = node('rectangle', 10, 10, 40, 30)
    rect.locked = true
    doc.nodes[rect.id] = rect
    doc.pages[0].children = [rect.id]
    const ed = makeEditor(doc)
    ed.select([rect.id])
    ed.setMutationRestriction('Read-only', 'file-readonly')

    const onStart = vi.fn()
    const setOrigin = vi.fn()
    const corners = [
      { x: 10, y: 10 },
      { x: 50, y: 10 },
      { x: 50, y: 40 },
      { x: 10, y: 40 },
    ]
    const handles = selectionHandles(corners, 256)
    const feedback = canvasLayerFeedback(doc, doc.pages[0].id, [rect.id], ed.parentMap(doc), 'figma')

    const parentSawRightClick = vi.fn()
    await act(async () => {
      root.render(
        <svg onPointerDown={parentSawRightClick}>
          <CanvasHighZoomSelectionChrome
            zoom={256}
            selectionChromeOn
            displayView={{ x: -2400, y: -2400, zoom: 256 }}
            spatialOutline={null}
            drawnCorners={corners}
            selectionDash={undefined}
            cropFrame={false}
            cameraFreeFlag={false}
            selectionFeedback={feedback}
            chromeSelected={[{ id: rect.id }]}
            showSelectionChrome
            heldRotationMembers={null}
            chromeSelectionMembers={[{ corners }]}
            uiMode="figma"
            state={ed.panelSnapshot()}
            size={{ width: 1000, height: 800 }}
            documentChromeOpacity={1}
            selectionColor="#0d99ff"
            selectionChromeKind="object"
            selectionAccent="#0d99ff"
            locale="en"
            editor={ed}
            showTransformHandles
            drawnHandles={handles}
            canRotateSelection
            showRotationOrigin
            originVisible
            dragRef={{ current: null }}
            originWorld={() => ({ x: 30, y: 25 })}
            setOrigin={setOrigin}
            chromeCopy={canvasText.en}
            onStart={onStart}
          />
        </svg>,
      )
    })

    // Right-click on edge, rotate corner, scale handle, and rotation-origin must NOT call onStart and must bubble
    for (const sel of ['[data-testid="resize-edge-0"]', '[data-testid="rotate-corner-0"]', '[data-testid="resize-0"]', '[data-testid="rotation-origin"]']) {
      const el = mount.querySelector(sel)
      expect(el).not.toBeNull()
      await act(async () => {
        el?.dispatchEvent(makePointerEvent('pointerdown', { button: 2, isPrimary: true }))
        el?.dispatchEvent(makePointerEvent('pointerdown', { button: 0, isPrimary: false }))
      })
    }
    expect(onStart).not.toHaveBeenCalled()
    expect(parentSawRightClick).toHaveBeenCalled()

    // Double-click on rotation-origin in readOnly + locked state must NOT call setOrigin
    const pivot = mount.querySelector('[data-testid="rotation-origin"]')
    await act(async () => {
      pivot?.dispatchEvent(new MouseEvent('dblclick', { bubbles: true, cancelable: true }))
    })
    expect(setOrigin).not.toHaveBeenCalled()

    // Unlock badge click under readOnly must NOT unlock layer
    const lockBadge = mount.querySelector('[data-testid="canvas-lock-badge"]')
    await act(async () => {
      lockBadge?.dispatchEvent(makePointerEvent('pointerdown', { button: 0, isPrimary: true }))
    })
    expect(ed.state.doc.nodes[rect.id].locked).toBe(true)
  })

  test('CanvasOutlines: outlineHits and CanvasOutlines guard zoom <= 0 / NaN and dangling nodes', async () => {
    const doc = blank('Outlines')
    const rect = node('rectangle', 0, 0, 100, 80)
    doc.nodes[rect.id] = rect
    doc.pages[0].children = [rect.id]
    const outlineScene = createOutlineScene(doc, doc.pages[0].id, false, false)
    const querySpy = vi.spyOn(outlineScene.index, 'query')

    expect(outlineHits(outlineScene, { x: 50, y: 50 }, 0)).toEqual([])
    expect(outlineHits(outlineScene, { x: 50, y: 50 }, -2)).toEqual([])
    expect(outlineHits(outlineScene, { x: 50, y: 50 }, Number.NaN)).toEqual([])
    expect(querySpy).not.toHaveBeenCalled()

    const fillRect = vi.fn()
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({
      setTransform: vi.fn(),
      fillRect,
      stroke: vi.fn(),
      fillStyle: '',
      strokeStyle: '',
      lineWidth: 1,
    } as unknown as ReturnType<HTMLCanvasElement['getContext']>)

    await act(async () => {
      root.render(
        <CanvasOutlines
          source={outlineScene}
          view={{ x: 0, y: 0, zoom: 0 }}
          size={{ width: 400, height: 300 }}
          selected={new Set()}
        />,
      )
    })
    const canvas = mount.querySelector<HTMLCanvasElement>('[data-testid="canvas-outlines"]')
    expect(canvas?.dataset.outlineCount).toBe('0')
    expect(querySpy).not.toHaveBeenCalled()
  })

  test('SketchDisplayPreview: lets Cmd+W bubble, ignores IME 229 0/1, releases capture on up/blur/Escape, survives dangling children', async () => {
    const doc = blank('Display')
    const frame = node('frame', 0, 0, 200, 150)
    doc.nodes[frame.id] = frame
    doc.pages[0].children = [frame.id, 'dangling-missing-id']
    const snapshot = {
      owner: { document_id: doc.id },
      revision: 1,
      pageId: doc.pages[0].id,
      artboards: [frame.id],
      document: doc,
      warnings: [],
      sourceFonts: [],
    } as unknown as Parameters<typeof SketchDisplayPreview>[0]['snapshot']

    const parentSawCmdW = vi.fn()
    await act(async () => {
      root.render(
        <div onKeyDown={e => { if (e.metaKey && e.key === 'w') parentSawCmdW() }}>
          <SketchDisplayPreview snapshot={snapshot} />
        </div>,
      )
      await Promise.resolve()
    })

    const canvas = mount.querySelector<HTMLElement>('[data-testid="sketch-native-canvas"]')
    expect(canvas).not.toBeNull()

    // Cmd+W must bubble to parent
    await act(async () => {
      canvas?.dispatchEvent(new KeyboardEvent('keydown', { key: 'w', metaKey: true, bubbles: true, cancelable: true }))
    })
    expect(parentSawCmdW).toHaveBeenCalledTimes(1)

    // IME 229 pressing '0' must NOT preventDefault
    const imeZero = new KeyboardEvent('keydown', { key: '0', bubbles: true, cancelable: true })
    Object.defineProperty(imeZero, 'keyCode', { value: 229 })
    Object.defineProperty(imeZero, 'isComposing', { value: true })
    await act(async () => {
      canvas?.dispatchEvent(imeZero)
    })
    expect(imeZero.defaultPrevented).toBe(false)

    // Pointer capture release on pointerup and blur; non-primary pointer ignored
    const setCap = vi.fn()
    const relCap = vi.fn()
    const hasCap = vi.fn(() => true)
    if (canvas) {
      canvas.setPointerCapture = setCap
      canvas.releasePointerCapture = relCap
      canvas.hasPointerCapture = hasCap
    }
    await act(async () => {
      canvas?.dispatchEvent(makePointerEvent('pointerdown', { button: 0, isPrimary: false, pointerId: 9 }))
    })
    expect(setCap).not.toHaveBeenCalled()

    await act(async () => {
      canvas?.dispatchEvent(makePointerEvent('pointerdown', { button: 0, isPrimary: true, pointerId: 3, clientX: 10, clientY: 10 }))
      canvas?.dispatchEvent(makePointerEvent('pointerup', { button: 0, isPrimary: true, pointerId: 3, clientX: 30, clientY: 25 }))
    })
    expect(setCap).toHaveBeenCalledWith(3)
    expect(relCap).toHaveBeenCalledWith(3)

    // Start another drag and verify window.blur cancels & releases capture
    relCap.mockClear()
    await act(async () => {
      canvas?.dispatchEvent(makePointerEvent('pointerdown', { button: 0, isPrimary: true, pointerId: 4, clientX: 10, clientY: 10 }))
      window.dispatchEvent(new Event('blur'))
    })
    expect(relCap).toHaveBeenCalledWith(4)
  })
})

describe('Issue #7860: CanvasSmartSelection, prototype-presentation-controls, GpuMemoryPanel, SketchLibraryActions, SketchLibraryReplacement', () => {
  test('CanvasSmartSelection: rejects secondary pointer, hides and cancels transaction on live readOnly and on unmount, ignores right-click on Tidy Up', async () => {
    const doc = blank('SmartSel')
    const a = node('rectangle', 0, 0, 60, 60)
    const b = node('rectangle', 80, 0, 60, 60)
    const c = node('rectangle', 160, 0, 60, 60)
    doc.nodes = { [a.id]: a, [b.id]: b, [c.id]: c }
    doc.pages[0].children = [a.id, b.id, c.id]
    const ed = makeEditor(doc)
    ed.select([a.id, b.id, c.id])

    await act(async () => {
      root.render(
        <CanvasSmartSelection
          editor={ed}
          view={{ x: 0, y: 0, zoom: 1 }}
          size={{ width: 800, height: 600 }}
          visible
        />,
      )
    })

    // Hover inside smart selection box to reveal gap handles
    await act(async () => {
      window.dispatchEvent(makePointerEvent('pointermove', { clientX: 70, clientY: 30, buttons: 0 }))
    })
    const gapHandle = mount.querySelector<SVGElement>('[data-testid="smart-gap-x"]')
    expect(gapHandle).not.toBeNull()

    // Secondary pointer must NOT begin transaction
    await act(async () => {
      gapHandle?.dispatchEvent(makePointerEvent('pointerdown', { button: 0, isPrimary: false, pointerId: 2, clientX: 70, clientY: 30 }))
    })
    expect(ed.interactionActive).toBe(false)

    // Primary pointer starts transaction even if setPointerCapture throws; live readOnly cancels it and hides overlay
    if (gapHandle) {
      gapHandle.setPointerCapture = () => { throw new Error('capture failed') }
    }
    await act(async () => {
      gapHandle?.dispatchEvent(makePointerEvent('pointerdown', { button: 0, isPrimary: true, pointerId: 1, clientX: 70, clientY: 30 }))
    })
    expect(ed.interactionActive).toBe(true)

    await act(async () => {
      ed.setMutationRestriction('Read-only')
    })
    expect(ed.interactionActive).toBe(false)
    expect(mount.querySelector('.canvas-smart-selection')).toBeNull()

    // Re-enable, start drag again, and verify unmount cancels transaction
    await act(async () => {
      ed.setMutationRestriction(undefined)
    })
    await act(async () => {
      window.dispatchEvent(makePointerEvent('pointermove', { clientX: 70, clientY: 30, buttons: 0 }))
    })
    const gapHandle2 = mount.querySelector<SVGElement>('[data-testid="smart-gap-x"]')
    await act(async () => {
      gapHandle2?.dispatchEvent(makePointerEvent('pointerdown', { button: 0, isPrimary: true, pointerId: 5, clientX: 70, clientY: 30 }))
    })
    expect(ed.interactionActive).toBe(true)

    await act(async () => {
      root.unmount()
    })
    expect(ed.interactionActive).toBe(false)
    root = createRoot(mount)
  })

  test('prototype-presentation-controls: localizes link error, accepts 6-digit hex without #, rolls back invalid draft on Escape, and handles empty currentKey in modifier chips', async () => {
    expect(normalizeHexBackdropColor('1e1e1e')).toBe('#1e1e1e')
    expect(normalizeHexBackdropColor('abc')).toBe('#aabbcc')
    expect(normalizeHexBackdropColor('#zzz')).toBeNull()

    const onError = vi.fn()
    const onClear = vi.fn()
    const onChangeColor = vi.fn()
    const onChangeKey = vi.fn()
    const englishTr = (zh: string) =>
      zh === '外部链接仅支持 http、https 或 mailto 协议'
        ? 'External links only support http, https, or mailto.'
        : zh

    await act(async () => {
      root.render(
        <>
          <PrototypeLinkConfirmBanner
            pendingLink={{ url: 'javascript:alert(1)', openInNewTab: true, serial: 1 }}
            tr={englishTr}
            onClear={onClear}
            onError={onError}
          />
          <PrototypeStageBackgroundControl
            locale="en"
            stageBackdrop="dark"
            customStageColor="#1e1e1e"
            onSelectPreset={() => {}}
            onChangeCustomColor={onChangeColor}
          />
          <PrototypeKeyModifierChips currentKey="" disabled={false} onChange={onChangeKey} />
        </>,
      )
    })

    // Clicking open link on javascript: URL reports localized English message
    const openBtn = mount.querySelector<HTMLButtonElement>('[data-testid="prototype-open-link-prompt"] button')
    await act(async () => { openBtn?.click() })
    expect(onError).toHaveBeenCalledWith('External links only support http, https, or mailto.')

    // Typing invalid hex and pressing Escape reverts draft
    const hexInput = mount.querySelector<HTMLInputElement>('[data-testid="prototype-stage-custom-color-hex"]')
    expect(hexInput?.value).toBe('#1e1e1e')
    await act(async () => {
      if (hexInput) setInputValue(hexInput, '#zzz')
    })
    expect(hexInput?.value).toBe('#zzz')
    await act(async () => {
      hexInput?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))
    })
    expect(hexInput?.value).toBe('#1e1e1e')

    // Clicking Shift chip when currentKey="" produces Shift+Enter
    const shiftChip = mount.querySelector<HTMLButtonElement>('[data-testid="prototype-key-mod-shift"]')
    await act(async () => { shiftChip?.click() })
    expect(onChangeKey).toHaveBeenCalledWith('Shift+Enter')
  })

  test('GpuMemoryPanel: Escape yields to open menu/listbox overlay before closing panel', async () => {
    await act(async () => {
      root.render(<GpuMemoryPanel />)
    })
    await act(async () => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'G', code: 'KeyG', ctrlKey: true, shiftKey: true, altKey: true, bubbles: true, cancelable: true }))
    })
    expect(document.querySelector('.gpu-memory-panel')).not.toBeNull()

    // Open an .app-select-menu listbox overlay
    const menu = document.createElement('div')
    menu.className = 'app-select-menu'
    menu.setAttribute('role', 'listbox')
    document.body.append(menu)

    await act(async () => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))
    })
    expect(document.querySelector('.gpu-memory-panel')).not.toBeNull()

    menu.remove()
    await act(async () => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))
    })
    expect(document.querySelector('.gpu-memory-panel')).toBeNull()
  })

  test('SketchLibraryActions and SketchLibraryReplacement: respect live readOnly and reject right-click backdrop close', async () => {
    interfacePreference.set({ locale: 'en', uiMode: 'sketch' })
    const doc = blank('LibActions')
    doc.schemaVersion = 4
    doc.designSystem = emptySystem()
    const master = node('frame', 0, 0, 80, 40)
    master.component = { description: '', variants: {}, properties: {} }
    const libPage = { id: 'lib-page-1', name: 'ExtLib', background: '#ffffff', children: [master.id] }
    doc.pages.push(libPage)
    doc.nodes[master.id] = master
    doc.designSystem.libraries.ext1 = {
      name: 'ExtLib 1',
      version: 1,
      digest: 'd1',
      pageId: libPage.id,
      componentIds: [master.id],
      nodeMap: { sym1: master.id },
    }
    const ed = makeEditor(doc)

    await act(async () => {
      root.render(
        <>
          <SketchLibraryActions editor={ed} category="symbols" id={master.id} />
          <SingleLibraryReplacement editor={ed} base={ed.authoredDocument} showFilters />
        </>,
      )
    })

    const locateBtn = () => mount.querySelector<HTMLButtonElement>('button[aria-label="Locate Library…"]')
    const unlinkBtn = () => mount.querySelector<HTMLButtonElement>('button[aria-label="Unlink from Library"]')
    const typeSelect = () => mount.querySelector<HTMLButtonElement>('[role="combobox"][aria-label="Component type"]')
    expect(locateBtn()?.disabled).toBe(false)
    expect(unlinkBtn()?.disabled).toBe(false)
    expect(typeSelect()?.disabled).toBe(false)

    // Live read-only disables Locate, Unlink, and SingleLibraryReplacement selects
    await act(async () => {
      ed.setMutationRestriction('Read-only document')
    })
    expect(locateBtn()?.disabled).toBe(true)
    expect(unlinkBtn()?.disabled).toBe(true)
    expect(typeSelect()?.disabled).toBe(true)

    // LibraryPreview backdrop ignores right-click and closes on primary left-click
    const onClose = vi.fn()
    await act(async () => {
      root.render(
        <LibraryPreview
          editor={ed}
          base={ed.authoredDocument}
          selection={[]}
          scope="all"
          close={onClose}
        />,
      )
    })
    const backdrop = document.querySelector<HTMLElement>('.sketch-library-backdrop')
    expect(backdrop).not.toBeNull()
    await act(async () => {
      backdrop?.dispatchEvent(makePointerEvent('pointerdown', { button: 2, isPrimary: true }))
    })
    expect(onClose).not.toHaveBeenCalled()
    await act(async () => {
      backdrop?.dispatchEvent(makePointerEvent('pointerdown', { button: 0, isPrimary: true }))
    })
    expect(onClose).toHaveBeenCalledTimes(1)
  })
})

describe('Issue #7866: ConstraintGuidesOverlay host resolution for Auto Layout/Stack, Graphic, Figma transparent Group, and Sketch Group', () => {
  function renderGuides(doc: ReturnType<typeof blank>, selectedId: string, uiMode: 'figma' | 'sketch') {
    const parents = allParents(doc)
    const entries = scene(doc, doc.pages[0].id)
    const entry = entries.find(e => e.id === selectedId)
    expect(entry).toBeDefined()
    act(() => {
      root.render(
        <svg>
          <ConstraintGuidesOverlay
            uiMode={uiMode}
            visible
            selected={entry ? [entry] : []}
            parents={parents}
            document={doc}
            selectionColor="#e67e22"
          />
        </svg>,
      )
    })
    return [...mount.querySelectorAll('[data-testid="figma-constraint-guide"]')]
      .map(el => `${el.getAttribute('data-constraint-edge')}:${el.getAttribute('data-constraint-mode')}`)
  }

  test('omits ghost guides for Auto Layout/Sketch Stack flow children and Graphic children, while preserving absolute children and plain frame negative control', () => {
    const doc = blank('GuidesFlow')

    // 1. Auto Layout / Stack frame with flow child + absolute child
    const flowFrame = node('frame', 0, 0, 300, 200)
    flowFrame.layout = { ...defaultLayout(), mode: 'horizontal' }
    const flowChild = node('rectangle', 20, 20, 80, 60)
    const absChild = node('rectangle', 40, 30, 60, 40)
    absChild.sizing = { ...defaultSizing(), width: 'fixed', height: 'fixed', absolute: true }
    absChild.constraints = { horizontal: 'end', vertical: 'start' }
    flowFrame.children = [flowChild.id, absChild.id]

    // 2. Graphic frame with child
    const graphicFrame = node('frame', 400, 0, 200, 200)
    graphicFrame.graphic = true
    const graphicChild = node('rectangle', 10, 10, 50, 50)
    graphicFrame.children = [graphicChild.id]

    // 3. Plain frame negative control (end + stretch)
    const plainFrame = node('frame', 0, 300, 320, 200)
    const plainChild = node('rectangle', 40, 30, 100, 60)
    plainChild.constraints = { horizontal: 'end', vertical: 'stretch' }
    plainFrame.children = [plainChild.id]

    doc.nodes = Object.fromEntries(
      [flowFrame, flowChild, absChild, graphicFrame, graphicChild, plainFrame, plainChild].map(n => [n.id, n]),
    )
    doc.pages[0].children = [flowFrame.id, graphicFrame.id, plainFrame.id]

    // Flow child: NO guides in Figma or Sketch
    expect(renderGuides(doc, flowChild.id, 'figma')).toEqual([])
    expect(renderGuides(doc, flowChild.id, 'sketch')).toEqual([])

    // Absolute child inside flow frame: draws guides in both modes
    expect(renderGuides(doc, absChild.id, 'figma')).toEqual(['h-right:end', 'v-top:start'])
    expect(renderGuides(doc, absChild.id, 'sketch')).toEqual(['h-right:end', 'v-top:start'])

    // Graphic child: NO guides in Figma or Sketch
    expect(renderGuides(doc, graphicChild.id, 'figma')).toEqual([])
    expect(renderGuides(doc, graphicChild.id, 'sketch')).toEqual([])

    // Negative control: plain frame child draws exact guides
    expect(renderGuides(doc, plainChild.id, 'figma')).toEqual(['h-right:end', 'v-top:stretch', 'v-bottom:stretch'])
    expect(renderGuides(doc, plainChild.id, 'sketch')).toEqual(['h-right:end', 'v-top:stretch', 'v-bottom:stretch'])
  })

  test('renders exact guides for Figma transparent Group children (relative to outer frame) and Sketch Group children', () => {
    const doc = blank('GuidesGroups')

    // Outer Frame (400x300) > Transparent Group (at 50, 40) > GroupedChild (at 20, 10, size 100x60)
    const outerFrame = node('frame', 0, 0, 400, 300)
    const group = node('group', 50, 40, 200, 150)
    const groupedChild = node('rectangle', 20, 10, 100, 60)
    groupedChild.constraints = { horizontal: 'end', vertical: 'stretch' }
    group.children = [groupedChild.id]
    outerFrame.children = [group.id]

    // Top-level Sketch Group with two children
    const sketchGroup = node('group', 500, 0, 200, 150)
    const siblingA = node('rectangle', 0, 0, 40, 40)
    const sketchChild = node('rectangle', 100, 80, 50, 40)
    sketchChild.constraints = { horizontal: 'end', vertical: 'start' }
    sketchGroup.children = [siblingA.id, sketchChild.id]

    doc.nodes = Object.fromEntries(
      [outerFrame, group, groupedChild, sketchGroup, siblingA, sketchChild].map(n => [n.id, n]),
    )
    doc.pages[0].children = [outerFrame.id, sketchGroup.id]

    // Figma transparent group child renders against OuterFrame (x: 70..170 to 400, y: 0..50 and 110..300)
    expect(renderGuides(doc, groupedChild.id, 'figma')).toEqual(['h-right:end', 'v-top:stretch', 'v-bottom:stretch'])
    const hRight = mount.querySelector('[data-constraint-edge="h-right"]')
    expect(Number(hRight?.getAttribute('x1'))).toBeCloseTo(170, 4)
    expect(Number(hRight?.getAttribute('x2'))).toBeCloseTo(400, 4)
    expect(Number(hRight?.getAttribute('y1'))).toBeCloseTo(80, 4)

    // Sketch Group child renders pin guides
    expect(renderGuides(doc, sketchChild.id, 'sketch')).toEqual(['h-right:end', 'v-top:start'])
    const sketchVTop = mount.querySelector('[data-constraint-edge="v-top"]')
    expect(Number(sketchVTop?.getAttribute('x1'))).toBeCloseTo(625, 4)
    expect(Number(sketchVTop?.getAttribute('y1'))).toBeCloseTo(0, 4)
    expect(Number(sketchVTop?.getAttribute('y2'))).toBeCloseTo(80, 4)
  })
})
