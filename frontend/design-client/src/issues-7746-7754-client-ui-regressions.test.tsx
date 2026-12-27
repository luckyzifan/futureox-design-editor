// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { AllAssetsExport } from './AllAssetsExport'
import { ComponentPanel } from './ComponentPanel'
import { DevInspector } from './DevInspector'
import { ExportFramesPdfDialog } from './ExportFramesPdfDialog'
import { FigmaFontPicker } from './FigmaFontPicker'
import { PlaceImageStage } from './ImageCropAndPlaceOverlay'
import { Layers } from './Layers'
import { LocalWindowControl } from './LocalWindows'
import { Overlay } from './PrototypeOverlay'
import { PrototypeVideoLayer } from './PrototypeVideoLayer'
import { PrototypeWire } from './PrototypeWire'
import { SelectionColorsPanel } from './SelectionColorsPanel'
import { SketchPointControls } from './SketchPointControls'
import { CanvasTextEditor } from './TextEditor'
import { createClip } from './animation'
import { emptySystem } from './design-system'
import { Editor } from './engine'
import { scene } from './geometry'
import { clearPlaceImageQueue, enqueuePlaceImages, placeImageSnapshot } from './image-editing'
import { interfacePreference } from './interface-preference'
import { closeLayerFind, requestLayerFind } from './layer-find-session'
import { blank, defaultTextStyle, node, paint, uid, validateDocument } from './model'
import { PendingEditContext } from './pending-edit-context'
import type { DesktopSession } from './desktop-session'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let root: Root | undefined
let host: HTMLDivElement | undefined
const editors: Editor[] = []
const originalCreateObjectURL = URL.createObjectURL
const originalRevokeObjectURL = URL.revokeObjectURL
const originalPlay = window.HTMLMediaElement?.prototype.play
const originalPause = window.HTMLMediaElement?.prototype.pause
const originalLoad = window.HTMLMediaElement?.prototype.load

function track(editor: Editor): Editor {
  editors.push(editor)
  return editor
}

async function mount(element: React.ReactElement) {
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
  await act(async () => {
    root?.render(element)
  })
  return host
}

function makePointer(type: string, init: { clientX?: number; clientY?: number; pointerId?: number; button?: number; relatedTarget?: EventTarget | null } = {}) {
  const event = new MouseEvent(type, {
    bubbles: type !== 'lostpointercapture' && type !== 'pointerenter' && type !== 'pointerleave',
    cancelable: true,
    clientX: init.clientX ?? 0,
    clientY: init.clientY ?? 0,
    button: init.button ?? 0,
    relatedTarget: init.relatedTarget ?? null,
  })
  Object.defineProperties(event, {
    pointerId: { value: init.pointerId ?? 1 },
    isPrimary: { value: true },
    pointerType: { value: 'mouse' },
  })
  return event
}

function makeImeEscape(useKeyCode = false) {
  const event = new KeyboardEvent('keydown', {
    key: 'Escape',
    bubbles: true,
    cancelable: true,
    isComposing: !useKeyCode,
  })
  if (useKeyCode) {
    Object.defineProperty(event, 'keyCode', { value: 229 })
  }
  return event
}

function setInput(input: HTMLInputElement | HTMLTextAreaElement, value: string) {
  const proto = input instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype
  Object.getOwnPropertyDescriptor(proto, 'value')?.set?.call(input, value)
  input.dispatchEvent(new Event('input', { bubbles: true }))
  input.dispatchEvent(new Event('change', { bubbles: true }))
}

beforeEach(() => {
  interfacePreference.reset()
  clearPlaceImageQueue()
  closeLayerFind()
  if (!HTMLElement.prototype.setPointerCapture) {
    Object.defineProperty(HTMLElement.prototype, 'setPointerCapture', { configurable: true, value: () => {} })
  }
  if (!HTMLElement.prototype.releasePointerCapture) {
    Object.defineProperty(HTMLElement.prototype, 'releasePointerCapture', { configurable: true, value: () => {} })
  }
  if (!HTMLElement.prototype.hasPointerCapture) {
    Object.defineProperty(HTMLElement.prototype, 'hasPointerCapture', { configurable: true, value: () => false })
  }
  if (!window.matchMedia) {
    Object.defineProperty(window, 'matchMedia', {
      configurable: true,
      value: () => ({ matches: false, media: '', addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {}, dispatchEvent: () => false }),
    })
  }
  Object.defineProperty(URL, 'createObjectURL', { configurable: true, value: () => 'blob:test-url' })
  Object.defineProperty(URL, 'revokeObjectURL', { configurable: true, value: () => {} })
  Object.defineProperty(window.HTMLMediaElement.prototype, 'play', { configurable: true, value: vi.fn(() => Promise.resolve()) })
  Object.defineProperty(window.HTMLMediaElement.prototype, 'pause', { configurable: true, value: vi.fn() })
  Object.defineProperty(window.HTMLMediaElement.prototype, 'load', { configurable: true, value: vi.fn() })
})

afterEach(async () => {
  if (root) await act(async () => { root?.unmount() })
  root = undefined
  editors.splice(0).forEach(ed => ed.dispose())
  host?.remove()
  host = undefined
  clearPlaceImageQueue()
  closeLayerFind()
  delete (window as unknown as { coreDesktop?: unknown }).coreDesktop
  interfacePreference.reset()
  document.body.replaceChildren()
  Object.defineProperty(URL, 'createObjectURL', { configurable: true, value: originalCreateObjectURL })
  Object.defineProperty(URL, 'revokeObjectURL', { configurable: true, value: originalRevokeObjectURL })
  if (originalPlay) Object.defineProperty(window.HTMLMediaElement.prototype, 'play', { configurable: true, value: originalPlay })
  if (originalPause) Object.defineProperty(window.HTMLMediaElement.prototype, 'pause', { configurable: true, value: originalPause })
  if (originalLoad) Object.defineProperty(window.HTMLMediaElement.prototype, 'load', { configurable: true, value: originalLoad })
  vi.restoreAllMocks()
})

describe('#7746 ExportFramesPdfDialog and AllAssetsExport regressions', () => {
  test('ExportFramesPdfDialog portals to document.body, stops backdrop pointerdown propagation, selects eligible frames on scope switch after Clear, and recovers drag after lostpointercapture/blur', async () => {
    interfacePreference.set({ locale: 'en', uiMode: 'figma' })
    const doc = blank('PDF Dialog #7746')
    const f1 = node('frame', 0, 0, 200, 120); f1.name = 'Page1-A'
    const f2 = node('frame', 240, 0, 200, 120); f2.name = 'Page1-B'
    const p2Id = uid()
    const f3 = node('frame', 0, 0, 200, 120); f3.name = 'Page2-C'
    doc.pages[0].children = [f1.id, f2.id]
    doc.pages.push({ id: p2Id, name: 'Page 2', children: [f3.id], background: '#ffffff' })
    doc.nodes = { [f1.id]: f1, [f2.id]: f2, [f3.id]: f3 }
    const editor = track(new Editor(doc))

    let parentPointerDowns = 0
    let closes = 0
    await mount(
      <div onPointerDown={() => { parentPointerDowns += 1 }}>
        <ExportFramesPdfDialog editor={editor} onClose={() => { closes += 1 }} />
      </div>,
    )

    // 1. Portaled directly to document.body and backdrop stops propagation.
    const backdrop = document.body.querySelector<HTMLElement>('.modal-backdrop')
    expect(backdrop).not.toBeNull()
    expect(backdrop?.parentElement).toBe(document.body)
    expect(host?.querySelector('.export-frames-pdf-dialog')).toBeNull()

    // 2. Reorder button receives non-bubbling lostpointercapture and does not deadlock a second drag.
    const reorderButtons = () => [...document.body.querySelectorAll<HTMLButtonElement>('[data-testid="pdf-frame-reorder"]')]
    const rows = () => [...document.body.querySelectorAll<HTMLElement>('[data-pdf-frame-id]')]
    expect(rows().map(r => r.dataset.pdfFrameId)).toEqual([f1.id, f2.id])

    const firstHandle = reorderButtons()[0]
    await act(async () => {
      firstHandle.dispatchEvent(makePointer('pointerdown', { pointerId: 10 }))
      // lostpointercapture does not bubble per DOM spec!
      firstHandle.dispatchEvent(makePointer('lostpointercapture', { pointerId: 10 }))
    })

    // Second drag must succeed after lostpointercapture cleared drag.current.
    const secondRow = rows()[1]
    const originalElementFromPoint = document.elementFromPoint
    Object.defineProperty(document, 'elementFromPoint', {
      configurable: true,
      value: () => secondRow,
    })
    try {
      const handleAgain = reorderButtons()[0]
      await act(async () => {
        handleAgain.dispatchEvent(makePointer('pointerdown', { pointerId: 11 }))
        handleAgain.dispatchEvent(makePointer('pointerup', { pointerId: 11 }))
      })
      expect(rows().map(r => r.dataset.pdfFrameId)).toEqual([f2.id, f1.id])

      // Window blur also clears an active drag without deadlocking.
      const handleThird = reorderButtons()[0]
      await act(async () => {
        handleThird.dispatchEvent(makePointer('pointerdown', { pointerId: 12 }))
        window.dispatchEvent(new Event('blur'))
      })
      const rowTarget = rows()[1]
      Object.defineProperty(document, 'elementFromPoint', { configurable: true, value: () => rowTarget })
      await act(async () => {
        reorderButtons()[0].dispatchEvent(makePointer('pointerdown', { pointerId: 13 }))
        reorderButtons()[0].dispatchEvent(makePointer('pointerup', { pointerId: 13 }))
      })
      expect(rows().map(r => r.dataset.pdfFrameId)).toEqual([f1.id, f2.id])
    } finally {
      Object.defineProperty(document, 'elementFromPoint', { configurable: true, value: originalElementFromPoint })
    }

    // 3. Clearing selection then switching scope to all-pages selects all 3 eligible frames.
    const clearBtn = [...document.body.querySelectorAll<HTMLButtonElement>('button')].find(b => b.textContent?.trim() === 'Clear')
    expect(clearBtn).toBeDefined()
    await act(async () => { clearBtn?.click() })
    const submit = document.body.querySelector<HTMLButtonElement>('[data-testid="export-frames-pdf-submit"]')
    expect(submit?.disabled).toBe(true)
    expect(submit?.textContent).toContain('0-page')

    const scopeTrigger = document.body.querySelector<HTMLButtonElement>('[data-testid="export-frames-pdf-scope"]')
    await act(async () => { scopeTrigger?.click() })
    const allPagesOpt = document.body.querySelector<HTMLButtonElement>('[data-testid="export-frames-pdf-scope-menu"] [role="option"][data-value="all-pages"]')
    await act(async () => { allPagesOpt?.click() })
    expect(submit?.disabled).toBe(false)
    expect(submit?.textContent).toContain('3-page')

    // 4. Clicking backdrop closes without propagating pointerdown to parent.
    await act(async () => { backdrop?.dispatchEvent(makePointer('pointerdown', { pointerId: 14 })) })
    expect(closes).toBe(1)
    expect(parentPointerDowns).toBe(0)
  })

  test('AllAssetsExport uses custom DesktopSlider (0 native range inputs), disables layer focus while busy, and guards concurrent saveSingleItem', async () => {
    interfacePreference.set({ locale: 'en', uiMode: 'figma' })
    const doc = blank('All Assets #7746')
    const p2Id = uid()
    const card = node('rectangle', 0, 0, 80, 40); card.name = 'HeroCard'
    card.exportSettings = [
      { id: 'j1', format: 'jpeg', scale: 1, suffix: '' },
      { id: 'w1', format: 'webp', scale: 1, suffix: '-w' },
    ]
    const other = node('rectangle', 0, 0, 80, 40); other.name = 'Page2Card'
    other.exportSettings = [{ id: 'p2', format: 'png', scale: 1, suffix: '' }]
    doc.pages[0].children = [card.id]
    doc.pages.push({ id: p2Id, name: 'Page 2', children: [other.id], background: '#ffffff' })
    doc.nodes = { [card.id]: card, [other.id]: other }
    const editor = track(new Editor(doc))

    let resolveSave: ((v: { status: 'ok'; displayName: string }) => void) | null = null
    const saveExportFile = vi.fn(() => new Promise<{ status: 'ok'; displayName: string }>(resolve => { resolveSave = resolve }))
    ;(window as unknown as { coreDesktop: unknown }).coreDesktop = { version: 1, saveExportFile }

    const pendingEncodes: Array<() => void> = []
    const encode: import('./all-assets-run').AllAssetEncoder = vi.fn(
      () => new Promise<import('./all-assets-run').AllAssetEncoded>(resolve => {
        pendingEncodes.push(() => resolve({ bytes: new Uint8Array([1, 2, 3, 4]), width: 80, height: 40 }))
      }),
    )

    let closes = 0
    await mount(<AllAssetsExport editor={editor} encode={encode} onClose={() => { closes += 1 }} />)

    // 0 native <input type="range"> even with JPEG + lossy WebP visible!
    const lossless = host?.querySelector<HTMLInputElement>('input[aria-label="Batch lossless WebP"]')
    await act(async () => { lossless?.click() })
    expect(host?.querySelectorAll('input[type="range"]').length).toBe(0)
    expect(host?.querySelectorAll('[role="slider"]').length).toBe(2)

    // Switch scope to entire document and start export so busy === true.
    const docRadio = [...(host?.querySelectorAll<HTMLInputElement>('input[type="radio"]') ?? [])][1]
    await act(async () => { docRadio?.click() })
    const exportBtn = [...(host?.querySelectorAll<HTMLButtonElement>('button') ?? [])].find(b => b.textContent === 'Export selected presets')
    await act(async () => { exportBtn?.click() })

    // While busy, every .all-assets-layer-focus button MUST be disabled and cannot switch page or close dialog!
    const focusBtns = [...(host?.querySelectorAll<HTMLButtonElement>('.all-assets-layer-focus') ?? [])]
    expect(focusBtns.length).toBe(2)
    expect(focusBtns.every(b => b.disabled)).toBe(true)
    const pageBefore = editor.state.page
    await act(async () => { focusBtns[1].click() })
    expect(editor.state.page).toBe(pageBefore)
    expect(closes).toBe(0)

    // Finish all 3 preset encodes so per-item Save buttons appear.
    await vi.waitFor(async () => {
      if (pendingEncodes.length) {
        await act(async () => {
          while (pendingEncodes.length) pendingEncodes.shift()?.()
          await Promise.resolve()
        })
      }
      expect(host?.querySelectorAll('.all-assets-results button').length ?? 0).toBeGreaterThan(0)
    })

    // Concurrent clicks on saveSingleItem must only open 1 native save dialog.
    const saveButtons = [...(host?.querySelectorAll<HTMLButtonElement>('.all-assets-results button') ?? [])]
    expect(saveButtons.length).toBeGreaterThan(0)
    await act(async () => {
      saveButtons[0].click()
      saveButtons[0].click()
    })
    await vi.waitFor(() => expect(saveExportFile).toHaveBeenCalledTimes(1))
    expect(saveButtons[0].disabled).toBe(true)

    await act(async () => {
      resolveSave?.({ status: 'ok', displayName: 'HeroCard.jpg' })
      await Promise.resolve()
    })
    await vi.waitFor(() => expect(saveButtons[0].disabled).toBe(false))
  })
})

describe('#7747 SelectionColorsPanel regressions', () => {
  test('uses custom slider with 0 native range inputs, shares 15-row cap across solids + gradients, respects per-use locks in Sketch mixed selection, guards IME Escape, and portals settings menu', async () => {
    interfacePreference.set({
      uiMode: 'sketch',
      locale: 'en',
      sketchSelectionColorsCombineOpacity: true,
      sketchSelectionColorsExpanded: true,
    })
    const doc = blank('SelectionColors #7747')
    const ids: string[] = []
    for (let i = 0; i < 10; i += 1) {
      const r = node('rectangle', i * 20, 0, 16, 16)
      r.fills = [paint(`#${String(i).padStart(2, '0')}44aa`)]
      doc.nodes[r.id] = r
      ids.push(r.id)
    }
    for (let i = 0; i < 6; i += 1) {
      const g = node('rectangle', i * 20, 40, 16, 16)
      g.fills = [{
        ...paint('#ff0000', 'linear'),
        angle: i * 15,
        stops: [{ offset: 0, color: `#${String(i).padStart(2, '0')}1122` }, { offset: 1, color: '#ffffff' }],
      }]
      doc.nodes[g.id] = g
      ids.push(g.id)
    }
    doc.pages[0].children = ids
    const editor = track(new Editor(doc))
    editor.select(ids)

    await mount(
      <PendingEditContext.Provider value={editor}>
        <SelectionColorsPanel editor={editor} />
      </PendingEditContext.Provider>,
    )

    // 1. 0 native <input type="range">, 10 custom DesktopSliders!
    expect(host?.querySelectorAll('input[type="range"]').length).toBe(0)
    expect(host?.querySelectorAll('[role="slider"].sketch-selection-opacity-slider').length).toBe(10)

    // 2. Shared 15-row cap across 10 solids + 6 gradients -> 15 rows initially, Show All reveals the 16th row!
    const rowCount = () => host?.querySelectorAll('.selection-color-row').length ?? 0
    expect(rowCount()).toBe(15)
    const showAll = host?.querySelector<HTMLButtonElement>('.sketch-selection-colors-show-all')
    expect(showAll).not.toBeNull()
    await act(async () => { showAll?.click() })
    expect(rowCount()).toBe(16)
    expect(host?.querySelector('.sketch-selection-colors-show-all')).toBeNull()

    // 3. Settings menu portals to document.body and ignores IME Escape while closing on normal Escape.
    const details = host?.querySelector<HTMLDetailsElement>('.sketch-selection-color-settings')
    expect(details).not.toBeNull()
    await act(async () => {
      if (details) {
        details.open = true
        details.dispatchEvent(new Event('toggle'))
      }
    })
    const menu = document.body.querySelector<HTMLElement>('.sketch-selection-color-settings-menu')
    expect(menu).not.toBeNull()
    expect(menu?.parentElement).toBe(document.body)

    await act(async () => { window.dispatchEvent(makeImeEscape(false)) })
    expect(document.body.querySelector('.sketch-selection-color-settings-menu')).not.toBeNull()
    await act(async () => { window.dispatchEvent(makeImeEscape(true)) })
    expect(document.body.querySelector('.sketch-selection-color-settings-menu')).not.toBeNull()

    await act(async () => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))
    })
    expect(document.body.querySelector('.sketch-selection-color-settings-menu')).toBeNull()
    expect(details?.open).toBe(false)

    // 4. Sketch mixed selection (1 locked + 1 unlocked) keeps unlocked layer's color editable!
    const mixedDoc = blank('Mixed Lock #7747')
    const lockedRect = node('rectangle', 0, 0, 50, 50); lockedRect.locked = true; lockedRect.fills = [paint('#112233')]
    const unlockedRect = node('rectangle', 60, 0, 50, 50); unlockedRect.fills = [paint('#44cc66')]
    mixedDoc.nodes = { [lockedRect.id]: lockedRect, [unlockedRect.id]: unlockedRect }
    mixedDoc.pages[0].children = [lockedRect.id, unlockedRect.id]
    const mixedEditor = track(new Editor(mixedDoc))
    mixedEditor.select([lockedRect.id, unlockedRect.id])
    await act(async () => {
      root?.render(
        <PendingEditContext.Provider value={mixedEditor}>
          <SelectionColorsPanel editor={mixedEditor} />
        </PendingEditContext.Provider>,
      )
    })
    const lockedRow = host?.querySelector<HTMLElement>('.selection-color-row[data-selection-color="#112233"]')
    const unlockedRow = host?.querySelector<HTMLElement>('.selection-color-row[data-selection-color="#44cc66"]')
    expect(lockedRow?.querySelector<HTMLInputElement>('input.color-readout')?.disabled).toBe(true)
    expect(unlockedRow?.querySelector<HTMLInputElement>('input.color-readout')?.disabled).toBe(false)
  })
})

describe('#7748 PrototypeWire, PrototypeVideoLayer, and PrototypeOverlay regressions', () => {
  test('PrototypeWire enforces readOnly/protected-page guard, anchors chooser near handle using AppSelect, guards IME Escape, and cleans up drag on blur', async () => {
    interfacePreference.set({ uiMode: 'figma', locale: 'en' })
    const doc = blank('ProtoWire #7748')
    const a = node('frame', 200, 150, 120, 80); a.name = 'Proto A'
    const b = node('frame', 420, 150, 120, 80); b.name = 'Proto B'
    doc.nodes = { [a.id]: a, [b.id]: b }
    doc.pages[0].children = [a.id, b.id]
    const editor = track(new Editor(doc))
    editor.select([a.id])
    const entries = scene(doc, doc.pages[0].id)

    // 1. Read-only mode hides all handles completely.
    editor.setMutationRestriction('Read-only')
    await mount(<PrototypeWire editor={editor} entries={entries} view={{ x: 0, y: 0, zoom: 1 }} locale="en" />)
    expect(host?.querySelectorAll('[data-testid^="prototype-wire-handle"]').length).toBe(0)

    // 2. Writable mode renders handles, anchors chooser near right handle (x = 320 + 14 = 334, y = 190), ignores IME Escape, closes on normal Escape.
    editor.setMutationRestriction(undefined)
    await act(async () => {
      root?.render(<PrototypeWire editor={editor} entries={entries} view={{ x: 0, y: 0, zoom: 1 }} locale="en" />)
    })
    const rightHandle = host?.querySelector<HTMLButtonElement>('[data-testid="prototype-wire-handle"]')
    expect(rightHandle).not.toBeNull()
    await act(async () => { rightHandle?.click() })
    const choiceWrap = host?.querySelector<HTMLElement>('.prototype-wire-choice')
    expect(choiceWrap).not.toBeNull()
    expect(choiceWrap?.style.transform).toContain('translate3d(334px, 190px, 0)')

    await act(async () => { window.dispatchEvent(makeImeEscape(false)) })
    expect(host?.querySelector('.prototype-wire-choice')).not.toBeNull()
    await act(async () => { window.dispatchEvent(makeImeEscape(true)) })
    expect(host?.querySelector('.prototype-wire-choice')).not.toBeNull()
    await act(async () => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))
    })
    expect(host?.querySelector('.prototype-wire-choice')).toBeNull()

    // 3. Window blur clears active drag preview cleanly.
    const wireLayer = host?.querySelector<HTMLDivElement>('.prototype-wire-layer')
    if (wireLayer) {
      vi.spyOn(wireLayer, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 800, 600))
    }
    const handle = host?.querySelector<HTMLButtonElement>('[data-testid="prototype-wire-handle"]')
    await act(async () => {
      handle?.dispatchEvent(makePointer('pointerdown', { clientX: 320, clientY: 190, pointerId: 4 }))
      handle?.dispatchEvent(makePointer('pointermove', { clientX: 450, clientY: 190, pointerId: 4 }))
    })
    expect(host?.querySelector('.prototype-wire-preview')).not.toBeNull()
    await act(async () => { window.dispatchEvent(new Event('blur')) })
    expect(host?.querySelector('.prototype-wire-preview')).toBeNull()
  })

  test('PrototypeVideoLayer mounts controls before hover, replaces native range with DesktopSlider, and preserves explicit pause across pointer leave/re-enter', async () => {
    await mount(
      <PrototypeVideoLayer
        nodeId="vid-7748"
        src="blob:test-video"
        width={300}
        height={180}
        transform="matrix(1,0,0,1,0,0)"
        radii={[0, 0, 0, 0]}
        settings={{ autoplay: false, muted: true }}
      />,
    )
    const video = host?.querySelector<HTMLVideoElement>('[data-testid="prototype-video-vid-7748"]')
    const controls = host?.querySelector<HTMLElement>('[data-testid="prototype-video-controls-vid-7748"]')
    const playBtn = host?.querySelector<HTMLButtonElement>('[data-testid="prototype-video-play-vid-7748"]')
    expect(controls).not.toBeNull()
    expect(controls?.getAttribute('data-controls-visible')).toBe('false')
    expect(host?.querySelectorAll('input[type="range"]').length).toBe(0)
    expect(host?.querySelector('[data-testid="prototype-video-scrub-vid-7748"]')?.getAttribute('role')).toBe('slider')

    // Keyboard focus reveals controls without hover.
    await act(async () => { playBtn?.focus() })
    expect(controls?.getAttribute('data-controls-visible')).toBe('true')
    await act(async () => { playBtn?.blur() })

    // First hover plays video; explicit click pauses; leaving and re-entering must NOT resume playback!
    await act(async () => { video?.dispatchEvent(makePointer('pointerover', { clientX: 20, clientY: 20 })) })
    expect(video?.getAttribute('data-playing')).toBe('true')
    await act(async () => { playBtn?.click() })
    expect(video?.getAttribute('data-playing')).toBe('false')
    await act(async () => { video?.dispatchEvent(makePointer('pointerout', { clientX: -10, clientY: -10 })) })
    await act(async () => { video?.dispatchEvent(makePointer('pointerover', { clientX: 20, clientY: 20 })) })
    expect(video?.getAttribute('data-playing')).toBe('false')
  })

  test('PrototypeOverlay releases pointer capture on pointerup and clears drag state on window blur', async () => {
    const doc = blank('Overlay Drag #7748')
    const modal = node('frame', 0, 0, 200, 120)
    modal.prototypeOverflow = 'vertical'
    modal.clip = true
    const tall = node('rectangle', 0, 0, 180, 400)
    modal.children = [tall.id]
    doc.nodes = { [modal.id]: modal, [tall.id]: tall }
    doc.pages[0].children = [modal.id]
    const entries = scene(doc, doc.pages[0].id)

    await mount(
      <div data-prototype-overlay={modal.id}>
        <Overlay
          sketch={false}
          doc={doc}
          id={modal.id}
          pageId={doc.pages[0].id}
          entries={entries}
          box={{ x: 0, y: 0, width: 200, height: 120 }}
          zoom={1}
          blocked={() => false}
          dispatch={() => {}}
          hotspotEvents={() => ({})}
        />
      </div>,
    )
    const overlayHost = host?.querySelector<HTMLElement>('[data-prototype-overlay]')
    expect(overlayHost).not.toBeNull()
    let captured: number | null = null
    const setCap = vi.fn((id: number) => { captured = id })
    const releaseCap = vi.fn((id: number) => { if (captured === id) captured = null })
    if (overlayHost) {
      Object.defineProperty(overlayHost, 'setPointerCapture', { configurable: true, value: setCap })
      Object.defineProperty(overlayHost, 'releasePointerCapture', { configurable: true, value: releaseCap })
      Object.defineProperty(overlayHost, 'hasPointerCapture', { configurable: true, value: (id: number) => captured === id })
    }
    const overlayEl = host?.querySelector<HTMLElement>('.prototype-overlay')
    await act(async () => {
      overlayEl?.dispatchEvent(makePointer('pointerdown', { clientX: 50, clientY: 50, pointerId: 21 }))
      window.dispatchEvent(makePointer('pointermove', { clientX: 50, clientY: 20, pointerId: 21 }))
    })
    expect(setCap).toHaveBeenCalledWith(21)
    await act(async () => {
      window.dispatchEvent(makePointer('pointerup', { clientX: 50, clientY: 20, pointerId: 21 }))
    })
    expect(releaseCap).toHaveBeenCalledWith(21)

    // Window blur mid-drag also releases capture and cancels drag.
    await act(async () => {
      overlayEl?.dispatchEvent(makePointer('pointerdown', { clientX: 50, clientY: 50, pointerId: 22 }))
      window.dispatchEvent(makePointer('pointermove', { clientX: 50, clientY: 30, pointerId: 22 }))
    })
    expect(setCap).toHaveBeenCalledWith(22)
    await act(async () => { window.dispatchEvent(new Event('blur')) })
    expect(releaseCap).toHaveBeenCalledWith(22)
  })
})

describe('#7749 SketchPointControls, PlaceImageStage, and LocalWindowControl regressions', () => {
  test('SketchPointControls disables all anchor/corner/fill-rule/tool controls when editor.readOnly and guards corner Escape IME', async () => {
    interfacePreference.set({ uiMode: 'sketch', locale: 'en' })
    const doc = blank('Point Controls #7749')
    const vec = node('vector', 0, 0, 100, 100)
    vec.network = {
      fillRule: 'nonzero',
      vertices: [
        { id: 'v1', x: 0, y: 0 },
        { id: 'v2', x: 100, y: 0 },
        { id: 'v3', x: 50, y: 100 },
      ],
      edges: [
        { id: 'e1', from: 'v1', to: 'v2' },
        { id: 'e2', from: 'v2', to: 'v3' },
        { id: 'e3', from: 'v3', to: 'v1' },
      ],
    }
    doc.nodes[vec.id] = vec
    doc.pages[0].children = [vec.id]
    const editor = track(new Editor(doc))
    editor.set({ selection: [vec.id], tool: 'vector', editingVertex: 'v1', editingVertices: ['v1'] })
    editor.setMutationRestriction('Read-only')

    await mount(
      <PendingEditContext.Provider value={editor}>
        <SketchPointControls editor={editor} node={editor.state.doc.nodes[vec.id]} />
      </PendingEditContext.Provider>,
    )

    const pointTypeButtons = [...(host?.querySelectorAll<HTMLButtonElement>('[aria-label="Point type"] button') ?? [])]
    expect(pointTypeButtons.length).toBe(4)
    expect(pointTypeButtons.every(b => b.disabled)).toBe(true)
    const snapButtons = [...(host?.querySelectorAll<HTMLButtonElement>('[aria-label="Snap points"] button') ?? [])]
    expect(snapButtons.every(b => b.disabled)).toBe(true)
    expect(host?.querySelector<HTMLButtonElement>('[data-testid="vector-tool-paint"]')?.disabled).toBe(true)
    expect(host?.querySelector<HTMLButtonElement>('[data-testid="vector-tool-scissors"]')?.disabled).toBe(true)
    expect(host?.querySelector<HTMLButtonElement>('[data-testid="vector-fill-rule"] [role="combobox"]')?.disabled).toBe(true)
    expect(host?.querySelector<HTMLButtonElement>('button[aria-label="Corner settings"]')?.disabled).toBe(true)
    expect(host?.querySelector<HTMLButtonElement>('button[aria-label="Toggle maximum corner radius"]')?.disabled).toBe(true)

    // Writable mode: corner settings Escape ignores IME and closes on normal Escape.
    editor.setMutationRestriction(undefined)
    await act(async () => {
      root?.render(
        <PendingEditContext.Provider value={editor}>
          <SketchPointControls editor={editor} node={editor.state.doc.nodes[vec.id]} />
        </PendingEditContext.Provider>,
      )
    })
    const gear = host?.querySelector<HTMLButtonElement>('button[aria-label="Corner settings"]')
    expect(gear?.disabled).toBe(false)
    await act(async () => { gear?.click() })
    expect(gear?.getAttribute('aria-expanded')).toBe('true')
    await act(async () => { gear?.dispatchEvent(makeImeEscape(false)) })
    expect(gear?.getAttribute('aria-expanded')).toBe('true')
    await act(async () => { gear?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })) })
    expect(gear?.getAttribute('aria-expanded')).toBe('false')
  })

  test('PlaceImageStage cleans drag on window blur & lostpointercapture, layers Escape (drag -> queue), ignores IME Escape, and blocks readOnly', async () => {
    const doc = blank('PlaceImage #7749')
    const editor = track(new Editor(doc))
    const uri = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=='
    enqueuePlaceImages(editor, [
      { name: 'img-1.png', uri, width: 100, height: 100 },
      { name: 'img-2.png', uri, width: 100, height: 100 },
    ])
    const state = placeImageSnapshot()
    expect(state.items.length).toBe(2)

    await mount(
      <PlaceImageStage
        editor={editor}
        placeState={state}
        view={{ x: 0, y: 0, zoom: 1 }}
        size={{ width: 800, height: 600 }}
        locale="en"
        hitNodeAt={() => undefined}
        hostRect={() => new DOMRect(0, 0, 800, 600)}
      />,
    )
    const stage = host?.querySelector<HTMLElement>('[data-testid="place-image-stage"]')
    expect(stage).not.toBeNull()

    // 1. Window blur clears drag preview box so subsequent pointermove does not keep dragging.
    await act(async () => {
      stage?.dispatchEvent(makePointer('pointerdown', { clientX: 20, clientY: 20, pointerId: 3 }))
      stage?.dispatchEvent(makePointer('pointermove', { clientX: 140, clientY: 140, pointerId: 3 }))
    })
    expect(host?.querySelector('[data-testid="place-image-preview-rect"]')).not.toBeNull()
    await act(async () => { window.dispatchEvent(new Event('blur')) })
    expect(host?.querySelector('[data-testid="place-image-preview-rect"]')).toBeNull()
    await act(async () => {
      stage?.dispatchEvent(makePointer('pointermove', { clientX: 200, clientY: 200, pointerId: 3 }))
    })
    expect(host?.querySelector('[data-testid="place-image-preview-rect"]')).toBeNull()

    // 2. IME Escape leaves both drag and queue intact.
    await act(async () => {
      stage?.dispatchEvent(makePointer('pointerdown', { clientX: 20, clientY: 20, pointerId: 4 }))
      stage?.dispatchEvent(makePointer('pointermove', { clientX: 120, clientY: 120, pointerId: 4 }))
    })
    expect(host?.querySelector('[data-testid="place-image-preview-rect"]')).not.toBeNull()
    await act(async () => { window.dispatchEvent(makeImeEscape(false)) })
    await act(async () => { window.dispatchEvent(makeImeEscape(true)) })
    expect(host?.querySelector('[data-testid="place-image-preview-rect"]')).not.toBeNull()
    expect(placeImageSnapshot().items.length).toBe(2)

    // 3. Normal Escape mid-drag cancels ONLY the drag preview rect, preserving the batch queue.
    await act(async () => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))
    })
    expect(host?.querySelector('[data-testid="place-image-preview-rect"]')).toBeNull()
    expect(placeImageSnapshot().items.length).toBe(2)

    // 4. Second normal Escape (idle) clears the batch queue.
    await act(async () => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))
    })
    expect(placeImageSnapshot().items.length).toBe(0)
  })

  test('LocalWindowControl ignores IME Escape and blocks closing while newWindow is busy', async () => {
    const doc = blank('LocalWindows #7749')
    const editor = track(new Editor(doc))
    let resolveOpen: ((v: { status: 'ok' }) => void) | null = null
    ;(window as unknown as { coreDesktop: unknown }).coreDesktop = {
      version: 1,
      live: {
        observe: vi.fn(),
        openWindow: vi.fn(() => new Promise<{ status: 'ok' }>(resolve => { resolveOpen = resolve })),
      },
    }
    const session = {
      status: { busy: false },
      canOpenWindow: true,
      save: vi.fn(async () => true),
      workspaceSourceForTransfer: () => undefined,
      noteWorkspaceLease: () => {},
      refreshLocalHead: async () => {},
    } as unknown as DesktopSession

    await mount(<LocalWindowControl editor={editor} session={session} live={{ windowCount: 1, error: '', multiWindowActive: false }} />)
    const trigger = host?.querySelector<HTMLButtonElement>('.local-window-control > button')
    expect(trigger).not.toBeNull()
    await act(async () => { trigger?.click() })
    expect(document.body.querySelector('.local-window-popover')).not.toBeNull()

    // IME Escape on document, popover, and trigger must NOT close the popover!
    await act(async () => { document.dispatchEvent(makeImeEscape(false)) })
    await act(async () => { document.dispatchEvent(makeImeEscape(true)) })
    await act(async () => { document.body.querySelector('.local-window-popover')?.dispatchEvent(makeImeEscape(false)) })
    await act(async () => { trigger?.dispatchEvent(makeImeEscape(false)) })
    expect(document.body.querySelector('.local-window-popover')).not.toBeNull()

    // Triggering newWindow puts popover into busy state -> close button disabled & Escape/outside-click blocked until done.
    const openBtn = document.body.querySelector<HTMLButtonElement>('.local-window-popover .dialog-btn.primary')
    await act(async () => { openBtn?.click() })
    const closeBtn = document.body.querySelector<HTMLButtonElement>('.local-window-popover .dialog-close-btn')
    expect(closeBtn?.disabled).toBe(true)
    await act(async () => {
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))
      document.body.dispatchEvent(makePointer('pointerdown'))
    })
    expect(document.body.querySelector('.local-window-popover')).not.toBeNull()

    await act(async () => {
      resolveOpen?.({ status: 'ok' })
      await Promise.resolve()
    })
    expect(document.body.querySelector('.local-window-popover')).toBeNull()
  })
})

describe('#7753 CanvasTextEditor and FigmaFontPicker regressions', () => {
  test('CanvasTextEditor clears bindings.text on finish/flushDraft, clamps fontSize 9999 to 4096, toggles collapsed superscript/subscript off, and preserves connector names on flushDraft', async () => {
    interfacePreference.set({ uiMode: 'sketch', locale: 'en' })
    const doc = blank('TextEditor #7753')
    doc.schemaVersion = 4
    const sys = (doc.designSystem = emptySystem())
    sys.collections.c1 = { name: 'Copy', modes: ['Default'], defaultMode: 'Default' }
    sys.variables.vText = { name: 'label', kind: 'string', collection: 'c1', values: { Default: 'BoundVal' } }
    const txt = node('text', 20, 20, 160, 40)
    txt.name = 'BoundVal'
    txt.text = 'BoundVal'
    txt.fontSize = 16
    txt.textStyle = defaultTextStyle()
    txt.bindings = { text: 'vText' }
    doc.nodes[txt.id] = txt
    doc.pages[0].children = [txt.id]
    const editor = track(new Editor(doc))

    let closedCount = 0
    await mount(
      <CanvasTextEditor
        key={txt.id}
        editor={editor}
        document={editor.state.doc}
        node={editor.state.doc.nodes[txt.id]}
        matrix={[1, 0, 0, 1, 0, 0]}
        viewport={{ width: 900, height: 600 }}
        onPreview={() => {}}
        onClose={() => { closedCount += 1 }}
      />,
    )
    const textarea = host?.querySelector<HTMLTextAreaElement>('textarea')
    expect(textarea).not.toBeNull()
    await act(async () => { if (textarea) setInput(textarea, 'UserTypedText') })

    // Select all and type 9999 into inline font size -> clamps to 4096 instead of throwing alert & locking Done!
    await act(async () => {
      if (!textarea) return
      textarea.focus()
      textarea.setSelectionRange(0, textarea.value.length)
      document.dispatchEvent(new Event('selectionchange', { bubbles: true }))
      textarea.dispatchEvent(new Event('select', { bubbles: true }))
    })
    const sizeInput = host?.querySelector<HTMLInputElement>('input[aria-label="Selected text size"]')
    expect(sizeInput).not.toBeNull()
    await act(async () => {
      if (!sizeInput) return
      sizeInput.focus()
      setInput(sizeInput, '9999')
    })
    await act(async () => {
      sizeInput?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }))
    })

    const doneBtn = [...(host?.querySelectorAll<HTMLButtonElement>('button') ?? [])].find(b => b.textContent?.trim() === 'Done')
    expect(doneBtn).toBeDefined()
    await act(async () => { doneBtn?.click() })
    expect(closedCount).toBe(1)
    expect(host?.querySelector('[role="alert"]')).toBeNull()
    expect(editor.state.doc.nodes[txt.id].text).toBe('UserTypedText')
    expect(editor.state.doc.nodes[txt.id].bindings?.text).toBeUndefined()
    expect(editor.state.doc.nodes[txt.id].textRuns?.[0]?.fontSize).toBe(4096)
    expect(() => validateDocument(editor.state.doc)).not.toThrow()

    // Collapsed caret superscript and subscript toggle OFF on second click.
    const doc2 = blank('Collapsed Script #7753')
    const t2 = node('text', 10, 10, 160, 40)
    t2.text = 'Hello'
    t2.fontSize = 16
    t2.textStyle = defaultTextStyle()
    doc2.nodes[t2.id] = t2
    doc2.pages[0].children = [t2.id]
    const ed2 = track(new Editor(doc2))
    await act(async () => {
      root?.render(
        <CanvasTextEditor
          key={t2.id}
          editor={ed2}
          document={ed2.state.doc}
          node={ed2.state.doc.nodes[t2.id]}
          matrix={[1, 0, 0, 1, 0, 0]}
          viewport={{ width: 900, height: 600 }}
          initialCaret={2}
          onPreview={() => {}}
          onClose={() => {}}
        />,
      )
    })
    const supBtn = host?.querySelector<HTMLButtonElement>('[data-testid="rich-text-superscript"]')
    const subBtn = host?.querySelector<HTMLButtonElement>('[data-testid="rich-text-subscript"]')
    expect(supBtn?.getAttribute('aria-pressed')).toBe('false')
    await act(async () => { supBtn?.click() })
    expect(supBtn?.getAttribute('aria-pressed')).toBe('true')
    await act(async () => { supBtn?.click() })
    expect(supBtn?.getAttribute('aria-pressed')).toBe('false')

    await act(async () => { subBtn?.click() })
    expect(subBtn?.getAttribute('aria-pressed')).toBe('true')
    await act(async () => { subBtn?.click() })
    expect(subBtn?.getAttribute('aria-pressed')).toBe('false')

    // flushDraft preserves connector layer name (must NOT overwrite connector.name!).
    const doc3 = blank('Connector Flush #7753')
    doc3.schemaVersion = 41
    const boxA = node('rectangle', 0, 0, 50, 50)
    const boxB = node('rectangle', 150, 0, 50, 50)
    const conn = node('vector', 50, 25, 100, 20)
    conn.name = 'OldLabel'
    conn.text = 'OldLabel'
    conn.fontSize = 14
    conn.textStyle = defaultTextStyle()
    conn.connector = {
      from: { point: { x: 0, y: 10 }, nodeId: boxA.id, anchor: { x: 1, y: 0.5 } },
      to: { point: { x: 100, y: 10 }, nodeId: boxB.id, anchor: { x: 0, y: 0.5 } },
      style: 'straight',
    }
    doc3.nodes = { [boxA.id]: boxA, [boxB.id]: boxB, [conn.id]: conn }
    doc3.pages[0].children = [boxA.id, boxB.id, conn.id]
    const ed3 = track(new Editor(doc3))
    await act(async () => {
      root?.render(
        <CanvasTextEditor
          key={conn.id}
          editor={ed3}
          document={ed3.state.doc}
          node={ed3.state.doc.nodes[conn.id]}
          matrix={[1, 0, 0, 1, 0, 0]}
          viewport={{ width: 900, height: 600 }}
          onPreview={() => {}}
          onClose={() => {}}
        />,
      )
    })
    const connInput = host?.querySelector<HTMLTextAreaElement>('textarea')
    await act(async () => { if (connInput) setInput(connInput, 'NewConnectorText') })
    const boldBtn = host?.querySelector<HTMLButtonElement>('button[aria-label="Bold"]')
    await act(async () => { boldBtn?.click() })
    expect(ed3.state.doc.nodes[conn.id].text).toBe('NewConnectorText')
    expect(ed3.state.doc.nodes[conn.id].name).toBe('OldLabel')
  })

  test('FigmaFontPicker keyboard navigation reaches and selects inheritRow via Home / ArrowUp + Enter', async () => {
    interfacePreference.set({ uiMode: 'figma', locale: 'en' })
    const doc = blank('FontPicker #7753')
    const editor = track(new Editor(doc))
    const onSelectInherit = vi.fn()

    await mount(
      <FigmaFontPicker
        editor={editor}
        docFonts={doc.fonts}
        activeFontId="builtin:abeezee"
        activeWeight={400}
        activeItalic={false}
        allowInherit
        isInherited={false}
        onSelectResolved={() => {}}
        onSelectInherit={onSelectInherit}
        onImportFiles={async () => {}}
      />,
    )
    const trigger = host?.querySelector<HTMLButtonElement>('[data-testid="figma-font-picker-trigger"]')
    await act(async () => { trigger?.click() })
    const popover = document.body.querySelector<HTMLElement>('[data-testid="figma-font-popover"]')
    const search = popover?.querySelector<HTMLInputElement>('.figma-font-search input')
    expect(search).not.toBeNull()

    await act(async () => {
      search?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Home', bubbles: true, cancelable: true }))
    })
    const inheritBtn = popover?.querySelector<HTMLButtonElement>('[data-font-option-index="-1"]')
    expect(inheritBtn?.classList.contains('is-highlighted')).toBe(true)

    await act(async () => {
      search?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }))
    })
    expect(onSelectInherit).toHaveBeenCalledTimes(1)
  })
})

describe('#7754 DevInspector, ComponentPanel, and Layers regressions', () => {
  test('DevInspector rejects 128px ad-hoc scale, detects elseIf motion variables, and honors rem unit in HTML codegen', async () => {
    interfacePreference.set({ uiMode: 'figma', locale: 'en' })
    const doc = blank('DevInspector #7754')
    doc.schemaVersion = 42
    const sys = (doc.designSystem = emptySystem())
    sys.collections.motion = { name: 'Motion', modes: ['Default'], defaultMode: 'Default' }
    sys.variables.elseIfDur = { name: 'elseIfDuration', kind: 'timing', collection: 'motion', values: { Default: 320 } }
    const box = node('frame', 0, 0, 160, 80); box.name = 'Card'
    box.fills = [paint('#3366ff')]
    const dest = node('frame', 240, 0, 160, 80); dest.name = 'Dest'
    doc.nodes = { [box.id]: box, [dest.id]: dest }
    doc.pages[0].children = [box.id, dest.id]
    const clip = createClip(doc, doc.pages[0].id, [box.id], false, 'en')
    clip.name = 'FadeIn'
    clip.durationMs = 320
    clip.tracks[0].keyframes[1].timeMs = 320
    doc.animations = [clip]
    doc.prototype = {
      interactions: {
        [box.id]: [{
          trigger: 'click',
          actions: [{
            kind: 'if',
            expression: { kind: 'literal', value: false },
            thenActions: [],
            elseIf: [{
              condition: { kind: 'literal', value: true },
              actions: [{ kind: 'navigate', target: dest.id, transitionDurationVar: 'elseIfDur' }],
            }],
            elseActions: [],
          }],
        }],
      },
    }
    const editor = track(new Editor(doc))
    editor.select([box.id])

    await mount(<DevInspector editor={editor} document={doc} page={doc.pages[0].id} selection={[box.id]} locale="en" />)

    // 1. Motion variable bound inside elseIf branch MUST carry data-bound="true"!
    const motionVar = host?.querySelector<HTMLElement>('[data-testid="dev-motion-variable"][data-variable-id="elseIfDur"]')
    expect(motionVar).not.toBeNull()
    expect(motionVar?.getAttribute('data-bound')).toBe('true')
    expect(motionVar?.textContent).toContain('Bound')

    // 2. HTML code generation responds to switching dev-code-unit to rem!
    const htmlBtn = [...(host?.querySelectorAll<HTMLButtonElement>('button') ?? [])].find(b => b.textContent?.trim() === 'Generate HTML')
    expect(htmlBtn).toBeDefined()
    await act(async () => { htmlBtn?.click() })
    const codeBefore = host?.querySelector('[data-testid="dev-generated-code"]')?.textContent ?? ''
    expect(codeBefore).toContain('px')
    const unitTrigger = host?.querySelector<HTMLButtonElement>('[data-testid="dev-code-unit"]')
    await act(async () => { unitTrigger?.click() })
    const remOpt = document.body.querySelector<HTMLButtonElement>('[role="listbox"] [role="option"][data-value="rem"]')
    await act(async () => { remOpt?.click() })
    const codeAfter = host?.querySelector('[data-testid="dev-generated-code"]')?.textContent ?? ''
    expect(codeAfter).not.toBe(codeBefore)
    expect(codeAfter).toContain('rem')

    // 3. Ad-hoc export rejects "128px" cleanly with the scale/dimension validation error (does NOT treat it as 128x)!
    const scaleInput = host?.querySelector<HTMLInputElement>('[data-testid="dev-export-as-scale"]')
    const exportBtn = host?.querySelector<HTMLButtonElement>('[data-testid="dev-export-as-button"]')
    expect(scaleInput && exportBtn).toBeTruthy()
    await act(async () => { if (scaleInput) setInput(scaleInput, '128px') })
    await act(async () => { exportBtn?.click() })
    const alertText = host?.querySelector('[role="alert"]')?.textContent ?? ''
    expect(alertText).toContain('0.001–128')
  })

  test('ComponentPanel clears variantConflict when switching selection across component sets', async () => {
    interfacePreference.set({ uiMode: 'figma', locale: 'en' })
    const doc = blank('VariantConflict #7754')
    const setA = node('section', 0, 0, 260, 120); setA.name = 'ButtonSet'; setA.componentSet = true
    const vA = node('frame', 10, 10, 80, 40); vA.name = 'Size=Small'; vA.component = { variants: { Size: 'Small' }, properties: {} }
    const vB = node('frame', 110, 10, 80, 40); vB.name = 'Size=Large'; vB.component = { variants: { Size: 'Large' }, properties: {} }
    setA.children = [vA.id, vB.id]

    const setC = node('section', 0, 160, 180, 120); setC.name = 'CardSet'; setC.componentSet = true
    const vC = node('frame', 10, 10, 80, 40); vC.name = 'Size=Medium'; vC.component = { variants: { Size: 'Medium' }, properties: {} }
    setC.children = [vC.id]

    for (const item of [setA, vA, vB, setC, vC]) doc.nodes[item.id] = item
    doc.pages[0].children = [setA.id, setC.id]
    const editor = track(new Editor(doc))
    editor.select([vA.id])

    const renderFor = async (id: string) => {
      editor.select([id])
      await act(async () => {
        root?.render(
          <PendingEditContext.Provider value={editor}>
            <ComponentPanel editor={editor} node={editor.state.doc.nodes[id]} ids={[id]} />
          </PendingEditContext.Provider>,
        )
      })
    }
    await mount(
      <PendingEditContext.Provider value={editor}>
        <ComponentPanel editor={editor} node={editor.state.doc.nodes[vA.id]} ids={[vA.id]} />
      </PendingEditContext.Provider>,
    )

    // Trigger conflict on vA by editing Size -> Large (conflicts with vB).
    const sizeInput = host?.querySelector<HTMLInputElement>('input[aria-label="Variant value Size"]')
    expect(sizeInput).not.toBeNull()
    await act(async () => {
      if (!sizeInput) return
      setInput(sizeInput, 'Large')
      sizeInput.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }))
    })
    expect(host?.querySelector('[data-testid="variant-conflict-banner"]')).not.toBeNull()

    // Switch selection to vC in CardSet -> conflict banner MUST disappear immediately!
    await renderFor(vC.id)
    expect(host?.querySelector('[data-testid="variant-conflict-banner"]')).toBeNull()
    expect(editor.state.doc.nodes[vC.id].component?.variants.Size).toBe('Medium')
    expect(editor.state.doc.nodes[vB.id].component?.variants.Size).toBe('Large')
  })

  test('Layers applies Figma type filter chips to LayerFindPanel results and disables empty-area Paste in readOnly mode', async () => {
    interfacePreference.set({ uiMode: 'figma', locale: 'en' })
    const doc = blank('Layers #7754')
    const alphaRect = node('rectangle', 0, 0, 80, 40); alphaRect.name = 'AlphaRect'
    const alphaText = node('text', 0, 60, 80, 30); alphaText.name = 'AlphaText'; alphaText.text = 'Alpha'; alphaText.textStyle = defaultTextStyle()
    doc.nodes = { [alphaRect.id]: alphaRect, [alphaText.id]: alphaText }
    doc.pages[0].children = [alphaRect.id, alphaText.id]
    const editor = track(new Editor(doc))

    await mount(<Layers editor={editor} />)

    // 1. Open Figma Find, search "Alpha", click text filter chip -> narrows results to AlphaText only!
    await act(async () => { requestLayerFind() })
    const findInput = host?.querySelector<HTMLInputElement>('.layer-find .layer-search input')
    expect(findInput).not.toBeNull()
    await act(async () => { if (findInput) setInput(findInput, 'Alpha') })
    const resultNames = () => [...(host?.querySelectorAll<HTMLElement>('.layer-find [role="option"] .layer-name') ?? [])].map(el => el.textContent)
    expect(resultNames()).toEqual(['AlphaText', 'AlphaRect'])

    await act(async () => { host?.querySelector<HTMLButtonElement>('.windows-find-bar button[aria-expanded]')?.click() })
    const textChip = host?.querySelector<HTMLButtonElement>('[data-testid="figma-layer-type-filters"] [data-layer-filter="text"]')
    expect(textChip).not.toBeNull()
    await act(async () => { textChip?.click() })
    expect(textChip?.getAttribute('aria-pressed')).toBe('true')
    expect(resultNames()).toEqual(['AlphaText'])

    // Close find and verify read-only empty-area context menu disables Paste!
    await act(async () => { closeLayerFind() })
    editor.setMutationRestriction('Read-only')
    await act(async () => {
      root?.render(<Layers editor={editor} />)
    })
    const layerList = host?.querySelector<HTMLElement>('.layer-list')
    expect(layerList).not.toBeNull()
    await act(async () => {
      layerList?.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 40, clientY: 200 }))
    })
    const pasteBtn = document.body.querySelector<HTMLButtonElement>('.layers-empty-menu [data-menu-command="paste"]')
    expect(pasteBtn).not.toBeNull()
    expect(pasteBtn?.disabled).toBe(true)
  })
})
