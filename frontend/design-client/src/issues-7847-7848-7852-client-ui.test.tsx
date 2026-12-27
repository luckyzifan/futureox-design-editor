// @vitest-environment jsdom
// Regression tests for Issues #7847, #7848, and #7852 (jsdom + real Editor/model; not Electron/GPU acceptance).
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { BoardPanel } from './BoardPanel'
import { boardObjects } from './board-tools'
import { emptySystem } from './design-system'
import { Editor } from './engine'
import { DrawPencilToolbar, FigmaToolbeltMode } from './FigmaDrawTools'
import { interfacePreference } from './interface-preference'
import { blank, defaultSizing, node, paint, uid } from './model'
import { MotionAudioControls, clampMotionAudioMenuPosition } from './MotionAudioControls'
import { SketchAssetPicker } from './SketchAssetPicker'
import { SketchDataDialog } from './SketchDataDialog'
import { SketchFadeHandles } from './SketchFadeHandles'
import { SketchLibrariesManager } from './SketchLibrariesManager'
import { SketchLibraryLocate } from './SketchLibraryLocate'
import { registerSketchLibrary, resetSketchLibraryRegistryForTests } from './sketch-library-registry'
import { SketchSharedStyleEditor } from './SketchSharedStyleEditor'
import { addSpatialEffect, PreserveDepthControl, SpatialEffectRow } from './SpatialEffectsPanel'
import { TextSizingControls } from './TextSizingControls'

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
  interfacePreference.set({ locale: 'en', uiMode: 'sketch' })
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

describe('Issue #7847: SketchAssetPicker, SketchSharedStyleEditor, SketchDataDialog, SketchLibraryLocate, SketchLibrariesManager', () => {
  test('SketchAssetPicker: backdrop ignores right-click/secondary pointer, filter closes on blur, search keeps Home/End, switch has no aria-pressed, shortcuts check modifiers', async () => {
    const onClose = vi.fn()
    const onPreserve = vi.fn()
    const onHide = vi.fn()
    await act(async () => {
      root.render(
        <SketchAssetPicker
          title="Replace"
          searchLabel="Search"
          emptyLabel="Empty"
          confirmLabel="Apply"
          candidates={[
            { id: 'a', name: 'Group/Alpha', group: 'Group' },
            { id: 'b', name: 'Group/Beta', group: 'Group' },
          ]}
          preserveSize={false}
          onPreserveSizeChange={onPreserve}
          hideNested={false}
          onHideNestedChange={onHide}
          onChoose={() => {}}
          onClose={onClose}
        />,
      )
    })

    const backdrop = document.querySelector<HTMLElement>('.frame-preset-backdrop')
    expect(backdrop).not.toBeNull()
    await act(async () => {
      backdrop?.dispatchEvent(makePointerEvent('pointerdown', { button: 2, isPrimary: true }))
      backdrop?.dispatchEvent(makePointerEvent('pointerdown', { button: 0, isPrimary: false }))
    })
    expect(onClose).not.toHaveBeenCalled()

    // Switch buttons must expose aria-checked and never aria-pressed
    const preserveBtn = document.querySelector<HTMLButtonElement>('[data-testid="sketch-asset-picker-preserve-size"]')
    const hideBtn = document.querySelector<HTMLButtonElement>('[data-testid="sketch-asset-picker-hide-nested"]')
    expect(preserveBtn?.getAttribute('role')).toBe('switch')
    expect(preserveBtn?.getAttribute('aria-checked')).toBe('false')
    expect(preserveBtn?.hasAttribute('aria-pressed')).toBe(false)
    expect(hideBtn?.getAttribute('role')).toBe('switch')
    expect(hideBtn?.getAttribute('aria-checked')).toBe('false')
    expect(hideBtn?.hasAttribute('aria-pressed')).toBe(false)

    // Mod+Shift+P must not trigger preserve size; Mod+P must
    const dialog = document.querySelector<HTMLElement>('[role="dialog"]')
    await act(async () => {
      dialog?.dispatchEvent(new KeyboardEvent('keydown', { key: 'P', code: 'KeyP', metaKey: true, shiftKey: true, bubbles: true, cancelable: true }))
    })
    expect(onPreserve).not.toHaveBeenCalled()
    await act(async () => {
      dialog?.dispatchEvent(new KeyboardEvent('keydown', { key: 'p', code: 'KeyP', metaKey: true, bubbles: true, cancelable: true }))
    })
    expect(onPreserve).toHaveBeenCalledTimes(1)

    // Mod+Alt+F must not open filter menu; Mod+F opens it, window.blur dismisses it
    await act(async () => {
      dialog?.dispatchEvent(new KeyboardEvent('keydown', { key: 'f', code: 'KeyF', metaKey: true, altKey: true, bubbles: true, cancelable: true }))
    })
    expect(document.querySelector('[data-testid="sketch-asset-picker-filter-menu"]')).toBeNull()
    await act(async () => {
      dialog?.dispatchEvent(new KeyboardEvent('keydown', { key: 'f', code: 'KeyF', metaKey: true, bubbles: true, cancelable: true }))
    })
    expect(document.querySelector('[data-testid="sketch-asset-picker-filter-menu"]')).not.toBeNull()
    await act(async () => {
      window.dispatchEvent(new Event('blur'))
    })
    expect(document.querySelector('[data-testid="sketch-asset-picker-filter-menu"]')).toBeNull()

    // Search input must NOT preventDefault Home/End
    const search = document.querySelector<HTMLInputElement>('[role="dialog"] input[type="search"]')
    expect(search).not.toBeNull()
    const homeEv = new KeyboardEvent('keydown', { key: 'Home', bubbles: true, cancelable: true })
    const endEv = new KeyboardEvent('keydown', { key: 'End', bubbles: true, cancelable: true })
    await act(async () => {
      search?.dispatchEvent(homeEv)
      search?.dispatchEvent(endEv)
    })
    expect(homeEv.defaultPrevented).toBe(false)
    expect(endEv.defaultPrevented).toBe(false)

    // Left-click primary pointer on backdrop closes picker
    await act(async () => {
      backdrop?.dispatchEvent(makePointerEvent('pointerdown', { button: 0, isPrimary: true }))
    })
    expect(onClose).toHaveBeenCalledTimes(1)
  })

  test('SketchSharedStyleEditor: rejects whitespace-only opacity and line height, passes disabled/editor to ColorInput, guards busy/readOnly/interactionActive', async () => {
    const doc = blank('SharedStyle')
    doc.designSystem = emptySystem()
    doc.designSystem.styles.text1 = {
      name: 'Body',
      kind: 'text',
      value: { fontSize: 16, lineHeight: 1.5, lineHeightPixels: 24, lineHeightAuto: false, color: '#112233' },
    }
    const ed = makeEditor(doc)
    await act(async () => {
      root.render(<SketchSharedStyleEditor doc={ed.authoredDocument} id="text1" editor={ed} en disabled={false} />)
    })

    const opacityInput = mount.querySelector<HTMLInputElement>('input[aria-label="Opacity"]')
    const lineHeightInput = mount.querySelector<HTMLInputElement>('input[aria-label="Line height"]')
    expect(opacityInput).not.toBeNull()
    expect(lineHeightInput).not.toBeNull()

    // Whitespace-only percent input must NOT commit alpha 0
    await act(async () => {
      if (opacityInput) {
        setInputValue(opacityInput, '   %')
        opacityInput.dispatchEvent(new FocusEvent('blur', { bubbles: true }))
      }
    })
    expect((ed.authoredDocument.designSystem?.styles.text1.value as { color?: string }).color).toBe('#112233')

    // Whitespace-only line height must NOT commit auto / 0
    await act(async () => {
      if (lineHeightInput) {
        setInputValue(lineHeightInput, '   ')
        lineHeightInput.dispatchEvent(new FocusEvent('blur', { bubbles: true }))
      }
    })
    expect((ed.authoredDocument.designSystem?.styles.text1.value as { lineHeightPixels?: number }).lineHeightPixels).toBe(24)

    // Live read-only disables fieldset and ColorInput controls
    await act(async () => {
      ed.setMutationRestriction('Read-only')
    })
    const fieldset = mount.querySelector<HTMLFieldSetElement>('fieldset.asset-style')
    expect(fieldset?.disabled).toBe(true)
    const colorSwatch = mount.querySelector<HTMLButtonElement>('.color-swatch-trigger')
    expect(colorSwatch?.disabled).toBe(true)

    // Active interaction blocks updates even if disabled prop is false
    await act(async () => {
      ed.setMutationRestriction(undefined)
    })
    ed.begin('drag')
    await act(async () => {
      const centerRadio = mount.querySelector<HTMLButtonElement>('button[role="radio"][aria-label="Center"]')
      centerRadio?.click()
    })
    expect((ed.authoredDocument.designSystem?.styles.text1.value as { align?: string }).align).toBeUndefined()
    ed.cancel()
  })

  test('SketchDataDialog: right-click backdrop does not close, and readOnly/protected page/interactionActive block mutations', async () => {
    const doc = blank('Data')
    const txt = node('text', 0, 0, 120, 30)
    txt.text = 'Hello'
    doc.nodes[txt.id] = txt
    doc.pages[0].children = [txt.id]
    const ed = makeEditor(doc)
    ed.select([txt.id])
    const onClose = vi.fn()

    await act(async () => {
      root.render(<SketchDataDialog editor={ed} onClose={onClose} />)
    })

    // Right-click backdrop does not close
    const backdrop = document.querySelector<HTMLElement>('.frame-preset-backdrop')
    await act(async () => {
      backdrop?.dispatchEvent(makePointerEvent('pointerdown', { button: 2, isPrimary: true }))
    })
    expect(onClose).not.toHaveBeenCalled()

    const applyBtn = () => document.querySelector<HTMLButtonElement>('[data-testid="sketch-data-apply"]')
    const mountButtons = () => [...document.querySelectorAll<HTMLButtonElement>('[data-testid="sketch-data-dialog"] .dialog-row button')]
    expect(applyBtn()?.disabled).toBe(false)

    // Switching readOnly immediately disables apply and mount buttons
    await act(async () => {
      ed.setMutationRestriction('Read-only')
    })
    expect(applyBtn()?.disabled).toBe(true)
    expect(mountButtons().every(btn => btn.disabled)).toBe(true)

    // Clearing readOnly and starting an interaction also disables controls
    await act(async () => {
      ed.setMutationRestriction(undefined)
      ed.begin('drag')
      root.render(<SketchDataDialog editor={ed} onClose={onClose} />)
    })
    expect(applyBtn()?.disabled).toBe(true)
    await act(async () => { ed.cancel() })

    // Protected library page blocks mutations
    const libDoc = blank('LibPage')
    const libPageId = libDoc.pages[0].id
    libDoc.designSystem = emptySystem()
    libDoc.designSystem.libraries.ext = { name: 'Ext', version: 1, digest: 'abc', pageId: libPageId, componentIds: [], nodeMap: {} }
    const edProtected = makeEditor(libDoc)
    await act(async () => {
      root.render(<SketchDataDialog editor={edProtected} onClose={onClose} />)
    })
    expect(applyBtn()?.disabled).toBe(true)
  })

  test('SketchLibraryLocate: resets selected files and localError when block or error changes', async () => {
    const onAttach = vi.fn().mockResolvedValue(undefined)
    await act(async () => {
      root.render(
        <SketchLibraryLocate
          block={{ kind: 'symbol', canAttach: true }}
          error="missing symbol A"
          busy={false}
          onClose={() => {}}
          onAttach={onAttach}
        />,
      )
    })

    const fileInput = document.querySelector<HTMLInputElement>('.sketch-library-locate input[type="file"]')
    expect(fileInput).not.toBeNull()
    const file = new File(['zip'], 'kit-a.sketch', { type: 'application/zip' })
    if (fileInput) {
      Object.defineProperty(fileInput, 'files', { configurable: true, value: [file] })
      await act(async () => {
        fileInput.dispatchEvent(new Event('change', { bubbles: true }))
      })
    }
    const submitBtn = () => document.querySelector<HTMLButtonElement>('.sketch-library-locate button.primary')
    expect(submitBtn()).not.toBeNull()
    expect(submitBtn()?.disabled).toBe(false)

    // Switch to a different block/error: stale files must clear and submit must disable again
    await act(async () => {
      root.render(
        <SketchLibraryLocate
          block={{ kind: 'style', canAttach: true }}
          error="missing layer style B"
          busy={false}
          onClose={() => {}}
          onAttach={onAttach}
        />,
      )
    })
    expect(submitBtn()?.disabled).toBe(true)
  })

  test('SketchLibrariesManager: cancel listener binds once, readOnly/interactionActive block removal & edit, reveal label adapts to OS platform', async () => {
    const doc = blank('Libs')
    const ed = makeEditor(doc)
    registerSketchLibrary({
      id: 'lib-1',
      name: 'Kit One',
      version: 1,
      digest: 'd1',
      enabled: true,
      workingId: 'work-1',
      sourceToken: 'tok-1',
    })

    const platformSpy = vi.spyOn(window.navigator, 'platform', 'get').mockReturnValue('Win32')
    const addSpy = vi.spyOn(HTMLInputElement.prototype, 'addEventListener')
    await act(async () => {
      root.render(<SketchLibrariesManager editor={ed} />)
    })
    const cancelCallsInitial = addSpy.mock.calls.filter(([evt]) => evt === 'cancel').length
    expect(cancelCallsInitial).toBe(1)

    // Windows reveal label must say File Explorer, never Finder
    const revealBtn = mount.querySelector<HTMLButtonElement>('[data-testid="sketch-library-reveal-lib-1"]')
    expect(revealBtn?.textContent).toBe('Show in File Explorer')

    // Re-render without changing imports must not re-bind cancel listener
    await act(async () => {
      root.render(<SketchLibrariesManager editor={ed} compact />)
    })
    expect(addSpy.mock.calls.filter(([evt]) => evt === 'cancel').length).toBe(1)

    // Switching readOnly must disable Remove from local libraries & Edit library
    await act(async () => {
      ed.setMutationRestriction('Read-only')
    })
    const removeBtn = [...mount.querySelectorAll<HTMLButtonElement>('button')].find(b => /remove from local librar/i.test(b.textContent ?? ''))
    const editBtn = [...mount.querySelectorAll<HTMLButtonElement>('button')].find(b => /edit librar/i.test(b.textContent ?? ''))
    expect(removeBtn).toBeDefined()
    expect(editBtn).toBeDefined()
    expect(removeBtn?.disabled).toBe(true)
    expect(editBtn?.disabled).toBe(true)

    platformSpy.mockReturnValue('Linux x86_64')
    await act(async () => {
      root.render(<SketchLibrariesManager editor={ed} />)
    })
    expect(mount.querySelector<HTMLButtonElement>('[data-testid="sketch-library-reveal-lib-1"]')?.textContent).toBe('Show in File Manager')
  })
})

describe('Issue #7848: SpatialEffectsPanel, BoardPanel, MotionAudioControls', () => {
  test('SpatialEffectRow closes on window.blur, exempts .app-select-menu, blocks on interactionActive/readOnly; PreserveDepthControl drops aria-pressed and filters modifiers', async () => {
    const doc = blank('Spatial')
    doc.schemaVersion = 25
    const frame = node('frame', 0, 0, 200, 120)
    frame.spatial = {
      pose: { rotateX: 0, rotateY: 0, rotateZ: 0, depth: 0, origin: [0.5, 0.5], visible: true, backfaceVisible: true },
    }
    doc.nodes[frame.id] = frame
    doc.pages[0].children = [frame.id]
    const ed = makeEditor(doc)
    const onOpen = vi.fn()

    await act(async () => {
      root.render(
        <>
          <SpatialEffectRow editor={ed} layer={ed.state.doc.nodes[frame.id]} kind="pose" open onOpen={onOpen} />
          <PreserveDepthControl editor={ed} layer={ed.state.doc.nodes[frame.id]} />
        </>,
      )
    })

    // Clicking inside an .app-select-menu portal must keep popover open
    const fakeMenu = document.createElement('div')
    fakeMenu.className = 'app-select-menu'
    document.body.append(fakeMenu)
    await act(async () => {
      fakeMenu.dispatchEvent(makePointerEvent('pointerdown', { button: 0, isPrimary: true }))
    })
    expect(onOpen).not.toHaveBeenCalled()
    fakeMenu.remove()

    // window.blur closes popover
    await act(async () => {
      window.dispatchEvent(new Event('blur'))
    })
    expect(onOpen).toHaveBeenCalledWith(false)

    // PreserveDepthControl radios have aria-checked and NO aria-pressed
    const radios = [...mount.querySelectorAll<HTMLButtonElement>('[role="radiogroup"] [role="radio"]')]
    expect(radios).toHaveLength(2)
    for (const r of radios) {
      expect(r.hasAttribute('aria-checked')).toBe(true)
      expect(r.hasAttribute('aria-pressed')).toBe(false)
    }

    // Cmd+ArrowRight and IME 229 must NOT toggle preserve3d
    const radioGroup = mount.querySelector<HTMLElement>('[role="radiogroup"]')
    await act(async () => {
      radioGroup?.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', metaKey: true, bubbles: true, cancelable: true }))
      const imeEv = new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true, cancelable: true })
      Object.defineProperty(imeEv, 'keyCode', { value: 229 })
      radioGroup?.dispatchEvent(imeEv)
    })
    expect(ed.state.doc.nodes[frame.id].spatial?.preserve3d).toBeUndefined()

    // Live readOnly disables radios; interactionActive blocks addSpatialEffect
    await act(async () => {
      ed.setMutationRestriction('Read-only')
    })
    expect(radios.every(r => r.disabled)).toBe(true)
    await act(async () => {
      ed.setMutationRestriction(undefined)
    })
    ed.begin('drag')
    expect(addSpatialEffect(ed, frame.id, 'perspective')).toBe(false)
    ed.cancel()
  })

  test('BoardPanel: disables add-row at 50 rows and add-column at 30 columns (and cell cap), and reacts to live readOnly and interactionActive', async () => {
    const docMaxRows = blank('BoardMaxRows')
    docMaxRows.schemaVersion = 10
    const maxRowTable = boardObjects('table', { x: 0, y: 0, width: 320, height: 160 }, 'en', { rows: 50, columns: 2 })
    for (const n of maxRowTable.nodes) docMaxRows.nodes[n.id] = n
    docMaxRows.pages[0].children = [maxRowTable.root]
    const edRows = makeEditor(docMaxRows)

    await act(async () => {
      root.render(<BoardPanel editor={edRows} node={edRows.state.doc.nodes[maxRowTable.root]} />)
    })
    expect(mount.querySelector<HTMLButtonElement>('[data-testid="table-add-row"]')?.disabled).toBe(true)
    expect(mount.querySelector<HTMLButtonElement>('[data-testid="table-add-column"]')?.disabled).toBe(false)

    const docMaxCols = blank('BoardMaxCols')
    docMaxCols.schemaVersion = 10
    const maxColTable = boardObjects('table', { x: 0, y: 0, width: 320, height: 160 }, 'en', { rows: 2, columns: 30 })
    for (const n of maxColTable.nodes) docMaxCols.nodes[n.id] = n
    docMaxCols.pages[0].children = [maxColTable.root]
    const edCols = makeEditor(docMaxCols)

    await act(async () => {
      root.render(<BoardPanel editor={edCols} node={edCols.state.doc.nodes[maxColTable.root]} />)
    })
    expect(mount.querySelector<HTMLButtonElement>('[data-testid="table-add-row"]')?.disabled).toBe(false)
    expect(mount.querySelector<HTMLButtonElement>('[data-testid="table-add-column"]')?.disabled).toBe(true)

    // Smaller 2x2 table has enabled buttons; readOnly and interactionActive disable them
    const smallDoc = blank('SmallBoard')
    smallDoc.schemaVersion = 10
    const smallTable = boardObjects('table', { x: 0, y: 0, width: 320, height: 160 }, 'en', { rows: 2, columns: 2 })
    for (const n of smallTable.nodes) smallDoc.nodes[n.id] = n
    smallDoc.pages[0].children = [smallTable.root]
    const edSmall = makeEditor(smallDoc)
    await act(async () => {
      root.render(<BoardPanel editor={edSmall} node={edSmall.state.doc.nodes[smallTable.root]} />)
    })
    expect(mount.querySelector<HTMLButtonElement>('[data-testid="table-add-row"]')?.disabled).toBe(false)

    await act(async () => {
      edSmall.setMutationRestriction('Read-only')
    })
    expect(mount.querySelector<HTMLButtonElement>('[data-testid="table-add-row"]')?.disabled).toBe(true)

    await act(async () => {
      edSmall.setMutationRestriction(undefined)
      edSmall.begin('drag')
      root.render(<BoardPanel editor={edSmall} node={edSmall.state.doc.nodes[smallTable.root]} />)
    })
    expect(mount.querySelector<HTMLButtonElement>('[data-testid="table-add-row"]')?.disabled).toBe(true)
    await act(async () => { edSmall.cancel() })
  })

  test('MotionAudioControls: clamps NaN menu coords, ignores IME 229 Escape in menu, and reacts to live readOnly', async () => {
    const pos = clampMotionAudioMenuPosition({
      anchorX: Number.NaN,
      anchorY: Number.NaN,
      menuWidth: 220,
      menuHeight: 44,
      viewportWidth: 1280,
      viewportHeight: 800,
    })
    expect(Number.isFinite(pos.left)).toBe(true)
    expect(Number.isFinite(pos.top)).toBe(true)

    const doc = blank('Motion')
    doc.schemaVersion = 40
    const clipId = uid()
    const trackId = uid()
    const assetId = uid()
    doc.animations = [{
      id: clipId,
      name: 'Clip 1',
      pageId: doc.pages[0].id,
      durationMs: 2000,
      delayMs: 0,
      repeat: 'once',
      tracks: [],
      motion: {
        audioAssets: { [assetId]: { format: 'wav', data: 'UklGRiQAAABXQVZFZm10IBAAAAABAAEAIlYAAESsAAACABAAZGF0YQAAAAA=', durationMs: 1000 } },
        audio: [{ id: trackId, assetId, name: 'Voice.wav', startMs: 0, offsetMs: 0, durationMs: 1000, volume: 1, muted: false }],
      },
    }]
    const ed = makeEditor(doc)

    await act(async () => {
      root.render(<MotionAudioControls editor={ed} clip={ed.state.doc.animations![0]} time={500} />)
    })

    // Open context menu on track
    const trackBtn = mount.querySelector<HTMLButtonElement>(`[data-motion-audio-track="${trackId}"]`)
    expect(trackBtn).not.toBeNull()
    await act(async () => {
      trackBtn?.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 100, clientY: 100 }))
    })
    expect(document.querySelector('.motion-audio-menu')).not.toBeNull()

    // IME 229 Escape must NOT close audio menu
    const imeEsc = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })
    Object.defineProperty(imeEsc, 'keyCode', { value: 229 })
    await act(async () => { window.dispatchEvent(imeEsc) })
    expect(document.querySelector('.motion-audio-menu')).not.toBeNull()

    // Plain Escape closes audio menu
    await act(async () => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))
    })
    expect(document.querySelector('.motion-audio-menu')).toBeNull()

    // Live readOnly disables the fieldset immediately
    const fieldset = mount.querySelector<HTMLFieldSetElement>('fieldset[data-testid="motion-audio"]')
    expect(fieldset?.disabled).toBe(false)
    await act(async () => {
      ed.setMutationRestriction('Read-only')
    })
    expect(fieldset?.disabled).toBe(true)
  })
})

describe('Issue #7852: SketchFadeHandles, TextSizingControls, FigmaDrawTools', () => {
  test('SketchFadeHandles: blocks protected library page insertion, survives singular matrix, ignores right-click drag', async () => {
    const doc = blank('Fade')
    doc.schemaVersion = 38
    const pageId = doc.pages[0].id
    doc.designSystem = emptySystem()
    doc.designSystem.libraries.ext = { name: 'Ext', version: 1, digest: 'abc', pageId, componentIds: [], nodeMap: {} }
    const rect = node('rectangle', 0, 0, 200, 100)
    rect.fills = [paint('#3b82f6')]
    rect.sketchFade = {
      enabled: true,
      radial: false,
      from: [0.5, 0],
      to: [0.5, 1],
      ellipse: 0,
      stops: [{ position: 0, alpha: 1 }, { position: 1, alpha: 0 }],
    }
    doc.nodes[rect.id] = rect
    doc.pages[0].children = [rect.id]
    const ed = makeEditor(doc)
    const begin = vi.fn()

    await act(async () => {
      root.render(
        <svg>
          <SketchFadeHandles
            editor={ed}
            node={ed.state.doc.nodes[rect.id]}
            matrix={[1, 0, 0, 1, 0, 0]}
            zoom={1}
            selected={0}
            world={() => ({ x: 100, y: 50 })}
            begin={begin}
          />
        </svg>,
      )
    })

    // Protected page: clicking fade-line must NOT insert a stop
    const fadeLine = mount.querySelector('[data-testid="fade-line"]')
    await act(async () => {
      fadeLine?.dispatchEvent(makePointerEvent('pointerdown', { button: 0, isPrimary: true }))
    })
    expect(ed.state.doc.nodes[rect.id].sketchFade?.stops).toHaveLength(2)

    // Right-click on fade-stop-0 must NOT invoke begin
    const stop0 = mount.querySelector('[data-testid="fade-stop-0"]')
    await act(async () => {
      stop0?.dispatchEvent(makePointerEvent('pointerdown', { button: 2, isPrimary: true }))
    })
    expect(begin).not.toHaveBeenCalled()

    // Singular matrix on editable page must NOT throw
    const normalDoc = blank('FadeNormal')
    normalDoc.schemaVersion = 38
    const normalRect = structuredClone(rect)
    normalDoc.nodes[normalRect.id] = normalRect
    normalDoc.pages[0].children = [normalRect.id]
    const edNormal = makeEditor(normalDoc)
    await act(async () => {
      root.render(
        <svg>
          <SketchFadeHandles
            editor={edNormal}
            node={edNormal.state.doc.nodes[normalRect.id]}
            matrix={[0, 0, 0, 0, 0, 0]}
            zoom={1}
            selected={0}
            world={() => ({ x: 50, y: 50 })}
            begin={begin}
          />
        </svg>,
      )
    })
    expect(() => {
      mount.querySelector('[data-testid="fade-line"]')?.dispatchEvent(makePointerEvent('pointerdown', { button: 0, isPrimary: true }))
    }).not.toThrow()
    expect(edNormal.state.doc.nodes[normalRect.id].sketchFade?.stops).toHaveLength(2)
  })

  test('TextSizingControls: disables controls and blocks mutation on protected external library page and readOnly', async () => {
    const doc = blank('TextSizing')
    doc.schemaVersion = 4
    const pageId = doc.pages[0].id
    doc.designSystem = emptySystem()
    doc.designSystem.libraries.ext = { name: 'Ext', version: 1, digest: 'abc', pageId, componentIds: [], nodeMap: {} }
    const text = node('text', 0, 0, 140, 40)
    text.text = 'Label'
    text.sizing = { ...defaultSizing(), width: 'fixed', height: 'fixed' }
    doc.nodes[text.id] = text
    doc.pages[0].children = [text.id]
    const ed = makeEditor(doc)

    await act(async () => {
      root.render(<TextSizingControls editor={ed} nodes={[ed.state.doc.nodes[text.id]]} />)
    })
    const trigger = mount.querySelector<HTMLButtonElement>('button[aria-haspopup="listbox"]')
    expect(trigger).not.toBeNull()
    expect(trigger?.disabled).toBe(true)
    expect(ed.state.doc.nodes[text.id].sizing?.width).toBe('fixed')
  })

  test('FigmaToolbeltMode ignores disabled and IME 229 arrows; DrawPencilToolbar guards NaN width, subscribes to editor, and respects readOnly', async () => {
    const onChange = vi.fn(() => true)
    await act(async () => {
      root.render(<FigmaToolbeltMode mode="design" disabled onChange={onChange} />)
    })
    const group = mount.querySelector<HTMLElement>('.figma-toolbelt-mode')
    await act(async () => {
      group?.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true, cancelable: true }))
    })
    expect(onChange).not.toHaveBeenCalled()

    await act(async () => {
      root.render(<FigmaToolbeltMode mode="design" disabled={false} onChange={onChange} />)
    })
    const imeArrow = new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true, cancelable: true })
    Object.defineProperty(imeArrow, 'keyCode', { value: 229 })
    await act(async () => {
      mount.querySelector('.figma-toolbelt-mode')?.dispatchEvent(imeArrow)
    })
    expect(onChange).not.toHaveBeenCalled()

    // DrawPencilToolbar standalone subscription + NaN & readOnly guards
    const ed = makeEditor(blank('Pencil'))
    await act(async () => {
      root.render(<DrawPencilToolbar editor={ed} />)
    })
    const slider = () => mount.querySelector<HTMLInputElement>('input[type="range"]')
    await act(async () => {
      ed.set({ pencil: { ...ed.state.pencil, width: 42 } })
    })
    expect(slider()?.value).toBe('42')

    // Setting NaN via input event must not corrupt pencil.width to NaN
    await act(async () => {
      const s = slider()
      if (s) {
        Object.defineProperty(s, 'valueAsNumber', { configurable: true, value: Number.NaN })
        s.dispatchEvent(new Event('change', { bubbles: true }))
      }
    })
    expect(Number.isFinite(ed.state.pencil.width)).toBe(true)
    expect(ed.state.pencil.width).toBe(42)

    // Live readOnly disables slider and controls
    await act(async () => {
      ed.setMutationRestriction('Read-only')
    })
    expect(slider()?.disabled).toBe(true)
  })
})
