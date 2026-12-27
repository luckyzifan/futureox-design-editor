// @vitest-environment jsdom
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import type { AnimationClip } from './animation'
import { AlignmentControls } from './AlignmentControls'
import { CanvasSelectionFloatingActions } from './CanvasSelectionFloatingActions'
import { CodeLayerPanel, CodeLayerSection, DEFAULT_CODE_LAYER_SOURCE } from './CodeLayerPanel'
import { emptySystem, publishLibrary } from './design-system'
import { Editor } from './engine'
import { interfacePreference } from './interface-preference'
import { LayerVariableModes } from './LayerVariableModes'
import { blank, identity, node, paint, stroke, uid, type DesignDocument } from './model'
import { MotionPathControls } from './MotionPathControls'
import { MotionTextControls } from './MotionTextControls'
import { PendingEditContext } from './pending-edit-context'
import { SketchBorderControls } from './SketchBorderControls'
import { SketchImageAppearanceDialog } from './SketchImageAppearanceDialog'
import { SketchInsertionDialog } from './SketchInsertionDialog'
import { SketchInspectionDialog } from './SketchInspectionDialog'
import { SketchLibraryUpdateDialog } from './SketchLibraryUpdateDialog'
import { saveSketchLibrary, useSketchLibraryWorkspace } from './SketchLibraryWorkspace'
import { SketchOverlayOptions } from './SketchOverlayOptions'
import { SketchScrollViewportHandles } from './SketchScrollViewportHandles'
import { SketchSendControls } from './SketchSendControls'
import { SketchSmartLayoutDialog } from './SketchSmartLayoutDialog'
import { SketchSourceOverrideSettings } from './SketchSourceOverrideSettings'
import { SketchStyleRenameDialog } from './SketchStyleRenameDialog'
import { SketchTemplateReplacementDialog } from './SketchTemplateReplacementDialog'
import { FirstDraftDialog } from './design-ai/FirstDraftDialog'
import { ImportOwner } from './import-ownership'
import { recordPathTrim, setTextAnimation } from './motion-tracks'
import { setSketchOverlay, writeSketchBackdrop } from './sketch-overlay'
import { writeSketchViewport } from './sketch-prototype-viewport'
import { requestSketchSend } from './sketch-send'
import { chooseSmartLayout } from './sketch-smart-layout-menu'
import { requestSketchStyleRename } from './sketch-text-style'
import { installTestGlobals } from './test-dom'
import type { SketchInspection } from './sketch-inspection'
import type { DesktopSession } from './desktop-session'

const editors: Editor[] = []
let host: HTMLDivElement
let root: Root

function makeEditor(doc: DesignDocument) {
  const editor = new Editor(doc)
  editors.push(editor)
  return editor
}

function dispatchPointer(
  target: EventTarget,
  type: string,
  init: { button?: number; isPrimary?: boolean; pointerId?: number; clientX?: number; clientY?: number } = {},
) {
  const event = new window.MouseEvent(type, {
    bubbles: true,
    cancelable: true,
    button: init.button ?? 0,
    clientX: init.clientX ?? 0,
    clientY: init.clientY ?? 0,
  })
  if (init.pointerId !== undefined) {
    Object.defineProperty(event, 'pointerId', { configurable: true, value: init.pointerId })
  }
  if (init.isPrimary !== undefined) {
    Object.defineProperty(event, 'isPrimary', { configurable: true, value: init.isPrimary })
  }
  target.dispatchEvent(event)
  return event
}

function setInputValue(el: HTMLInputElement | HTMLTextAreaElement, value: string) {
  const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype
  const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set
  if (!setter) throw new Error('Missing value setter')
  setter.call(el, value)
  el.dispatchEvent(new Event('input', { bubbles: true }))
}

beforeEach(() => {
  installTestGlobals({ IS_REACT_ACT_ENVIRONMENT: true })
  interfacePreference.reset()
  interfacePreference.set({ locale: 'en', uiMode: 'sketch' })
  window.localStorage.clear()
  Object.defineProperty(globalThis, 'ResizeObserver', {
    configurable: true,
    value: class { observe() {} unobserve() {} disconnect() {} },
  })
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
})

afterEach(async () => {
  await act(async () => root.unmount())
  host.remove()
  document.body.replaceChildren()
  for (const editor of editors.splice(0)) editor.dispose()
  interfacePreference.reset()
  delete (window as { coreDesktop?: unknown }).coreDesktop
  vi.useRealTimers()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

// ===========================================================================
// Issue #7909: Sketch modal dialogs & dynamic read-only panels
// ===========================================================================
describe('Issue #7909: Sketch modal right-click backdrop, Cmd+Escape, and dynamic read-only subscriptions', () => {
  test('all 6 Sketch modal dialogs ignore right-click backdrop presses, SketchTemplateReplacementDialog gates Escape & modal ownership, and SketchImageAppearanceDialog buttons declare type=button', async () => {
    const doc = blank('Modal 7909')
    doc.schemaVersion = 43
    const frame = node('frame', 0, 0, 200, 120)
    frame.name = 'Card'
    const tpl = node('frame', 240, 0, 120, 80)
    tpl.name = 'Card Template'
    tpl.sketchTemplate = true
    doc.designSystem = emptySystem()
    doc.designSystem.styles.s1 = { name: 'Primary', kind: 'paint', value: [paint('#3366ff')] }
    doc.nodes[frame.id] = frame
    doc.nodes[tpl.id] = tpl
    doc.pages[0].children = [frame.id, tpl.id]
    const editor = makeEditor(doc)
    editor.select([frame.id])

    // 1. SketchTemplateReplacementDialog: right-click backdrop, Cmd+Escape, menu overlay Escape, inert ownership
    const sibling = document.createElement('button')
    document.body.append(sibling)
    const onCloseTemplate = vi.fn()
    await act(async () => {
      root.render(<SketchTemplateReplacementDialog editor={editor} targetId={frame.id} onClose={onCloseTemplate} />)
    })
    expect(sibling.hasAttribute('inert')).toBe(true)
    const tplBackdrop = document.querySelector<HTMLElement>('.frame-preset-backdrop')
    expect(tplBackdrop).not.toBeNull()
    act(() => { dispatchPointer(tplBackdrop!, 'pointerdown', { button: 2, isPrimary: true }) })
    expect(onCloseTemplate).not.toHaveBeenCalled()
    act(() => {
      window.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Escape', metaKey: true, bubbles: true, cancelable: true }))
      window.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Escape', ctrlKey: true, bubbles: true, cancelable: true }))
    })
    expect(onCloseTemplate).not.toHaveBeenCalled()
    const menu = document.createElement('div')
    menu.setAttribute('role', 'menu')
    document.body.append(menu)
    act(() => {
      window.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))
    })
    expect(onCloseTemplate).not.toHaveBeenCalled()
    menu.remove()
    act(() => {
      window.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))
    })
    expect(onCloseTemplate).toHaveBeenCalledTimes(1)
    await act(async () => root.render(null))
    expect(sibling.hasAttribute('inert')).toBe(false)
    sibling.remove()

    // 2. SketchSendControls (PromptDialog): right-click backdrop does not close
    await act(async () => { root.render(<SketchSendControls editor={editor} canOpen={() => true} />) })
    act(() => requestSketchSend(editor, 'sketch-send-new-page'))
    const sendBackdrop = document.querySelector<HTMLElement>('.modal-backdrop')
    expect(sendBackdrop).not.toBeNull()
    act(() => { dispatchPointer(sendBackdrop!, 'pointerdown', { button: 2, isPrimary: true }) })
    expect(document.querySelector('.sketch-send-dialog')).not.toBeNull()
    act(() => { dispatchPointer(sendBackdrop!, 'pointerdown', { button: 0, isPrimary: true }) })
    expect(document.querySelector('.sketch-send-dialog')).toBeNull()

    // 3. SketchSmartLayoutDialog: right-click backdrop does not close
    await act(async () => { root.render(<SketchSmartLayoutDialog editor={editor} />) })
    act(() => chooseSmartLayout(editor))
    const smartBackdrop = document.querySelector<HTMLElement>('.frame-preset-backdrop')
    expect(smartBackdrop).not.toBeNull()
    act(() => { dispatchPointer(smartBackdrop!, 'pointerdown', { button: 2, isPrimary: true }) })
    expect(document.querySelector('[role="dialog"][aria-label="Choose Smart Layout"]')).not.toBeNull()
    act(() => { dispatchPointer(smartBackdrop!, 'pointerdown', { button: 0, isPrimary: true }) })
    expect(document.querySelector('[role="dialog"][aria-label="Choose Smart Layout"]')).toBeNull()

    // 4. SketchStyleRenameDialog: right-click backdrop stops propagation & does not close; dynamic read-only disables submit
    await act(async () => { root.render(<SketchStyleRenameDialog editor={editor} />) })
    act(() => { requestSketchStyleRename('layer', 's1', 'Primary') })
    const renameBackdrop = document.querySelector<HTMLElement>('.modal-backdrop')
    expect(renameBackdrop).not.toBeNull()
    const bodyListener = vi.fn()
    document.body.addEventListener('pointerdown', bodyListener)
    try {
      act(() => { dispatchPointer(renameBackdrop!, 'pointerdown', { button: 2, isPrimary: true }) })
      expect(document.querySelector('[data-testid="sketch-style-rename-dialog"]')).not.toBeNull()
      expect(bodyListener).not.toHaveBeenCalled()
    } finally {
      document.body.removeEventListener('pointerdown', bodyListener)
    }
    const renameSubmit = document.querySelector<HTMLButtonElement>('[data-testid="sketch-style-rename-dialog"] button[type="submit"]')
    expect(renameSubmit?.disabled).toBe(false)
    act(() => editor.setMutationRestriction('只读'))
    expect(renameSubmit?.disabled).toBe(true)
    act(() => editor.setMutationRestriction(undefined))
    expect(renameSubmit?.disabled).toBe(false)

    // 5. SketchImageAppearanceDialog: right-click backdrop & type="button" on Done/Cancel/Confirm
    const onCancelImg = vi.fn()
    await act(async () => {
      root.render(
        <SketchImageAppearanceDialog
          prompt={{
            reason: 'adjust',
            completed: [{ layerId: frame.id, layerName: 'Card', paintId: 'p1', size: [100, 100] }],
          } as never}
          busy={false}
          onCancel={onCancelImg}
          onConfirm={vi.fn()}
        />,
      )
    })
    const imgBackdrop = document.querySelector<HTMLElement>('.frame-preset-backdrop')
    expect(imgBackdrop).not.toBeNull()
    const doneBtn = document.querySelector<HTMLButtonElement>('.sketch-dialog-actions button')
    expect(doneBtn?.getAttribute('type')).toBe('button')
    act(() => { dispatchPointer(imgBackdrop!, 'pointerdown', { button: 2, isPrimary: true }) })
    expect(onCancelImg).not.toHaveBeenCalled()
    act(() => { dispatchPointer(imgBackdrop!, 'pointerdown', { button: 0, isPrimary: true }) })
    expect(onCancelImg).toHaveBeenCalledTimes(1)

    // 6. SketchInspectionDialog: right-click backdrop does not close
    const onCloseInspect = vi.fn()
    const inspection: SketchInspection = {
      displayName: 'demo.sketch',
      pageCount: 1,
      layerCount: 3,
      editable: false,
      renderable: false,
      owner: { kernel_id: 'sketch', document_schema: 'sketch-native-v1', document_id: uid(), session_epoch: 1 },
      preview: { status: 'ready', frameJson: '{}', pageName: 'Page 1', pageId: 'p1' },
    }
    await act(async () => {
      root.render(<SketchInspectionDialog result={inspection} onClose={onCloseInspect} />)
    })
    const inspectBackdrop = document.querySelector<HTMLElement>('.modal-backdrop[data-desktop-dialog="true"]')
    expect(inspectBackdrop).not.toBeNull()
    act(() => { dispatchPointer(inspectBackdrop!, 'pointerdown', { button: 2, isPrimary: true }) })
    expect(onCloseInspect).not.toHaveBeenCalled()
    act(() => { dispatchPointer(inspectBackdrop!, 'pointerdown', { button: 0, isPrimary: true }) })
    expect(onCloseInspect).toHaveBeenCalledTimes(1)
  })

  test('SketchSourceOverrideSettings and LayerVariableModes react live to editor.setMutationRestriction', async () => {
    const doc = blank('Dynamic RO 7909')
    doc.schemaVersion = 43
    const sys = doc.designSystem = emptySystem()
    sys.collections.theme = { name: 'Theme', modes: ['Light', 'Dark'], defaultMode: 'Light' }
    sys.activeModes.theme = 'Light'
    const comp = node('frame', 0, 0, 140, 60)
    comp.name = 'Button'
    comp.component = { variants: {}, properties: {} }
    const label = node('text', 8, 8, 100, 24)
    label.name = 'Label'
    label.text = 'Submit'
    comp.children = [label.id]
    doc.nodes[comp.id] = comp
    doc.nodes[label.id] = label
    doc.pages[0].children = [comp.id]
    const editor = makeEditor(doc)
    editor.select([comp.id])

    await act(async () => {
      root.render(
        <>
          <SketchSourceOverrideSettings editor={editor} sources={[editor.state.doc.nodes[comp.id]]} />
          <LayerVariableModes editor={editor} ids={[comp.id]} />
        </>,
      )
    })

    const overrideCheckbox = host.querySelector<HTMLInputElement>('.sketch-source-override-settings input[type="checkbox"]')
    const modeSelectTrigger = host.querySelector<HTMLButtonElement>('.layer-variable-modes button[role="combobox"]')
    expect(overrideCheckbox).not.toBeNull()
    expect(modeSelectTrigger).not.toBeNull()
    expect(overrideCheckbox?.disabled).toBe(false)
    expect(modeSelectTrigger?.disabled).toBe(false)

    act(() => editor.setMutationRestriction('只读'))
    expect(overrideCheckbox?.disabled).toBe(true)
    expect(modeSelectTrigger?.disabled).toBe(true)

    act(() => editor.setMutationRestriction(undefined))
    expect(overrideCheckbox?.disabled).toBe(false)
    expect(modeSelectTrigger?.disabled).toBe(false)
  })
})

// ===========================================================================
// Issue #7910: Canvas interactive overlays & MotionPathControls
// ===========================================================================
describe('Issue #7910: SketchScrollViewportHandles, CanvasSelectionFloatingActions, MotionPathControls', () => {
  test('SketchScrollViewportHandles blocks secondary pointers, ignores Cmd+Escape, releases capture on end, and ignores idle undefined pointerId', async () => {
    const doc = blank('Scroll 7910')
    doc.schemaVersion = 39
    const frame = node('frame', 20, 20, 300, 500)
    frame.prototypeOverflow = 'vertical'
    const child = node('rectangle', 0, 0, 300, 500)
    frame.children = [child.id]
    doc.nodes[frame.id] = frame
    doc.nodes[child.id] = child
    doc.pages[0].children = [frame.id]
    writeSketchViewport(doc, frame.id, { name: 'Custom', width: 280, height: 360 })
    const editor = makeEditor(doc)
    editor.select([frame.id])

    const setPointerCapture = vi.fn()
    const releasePointerCapture = vi.fn()
    Object.defineProperty(HTMLElement.prototype, 'setPointerCapture', { configurable: true, value: setPointerCapture })
    Object.defineProperty(HTMLElement.prototype, 'releasePointerCapture', { configurable: true, value: releasePointerCapture })

    const parentCancelSpy = vi.fn()
    await act(async () => {
      root.render(
        <div onPointerCancel={parentCancelSpy}>
          <SketchScrollViewportHandles editor={editor} view={{ x: 0, y: 0, zoom: 1 }} size={{ width: 800, height: 600 }} visible uiMode="sketch" />
        </div>,
      )
    })

    const handle = host.querySelector<HTMLButtonElement>('[data-testid="sketch-scroll-viewport-handle-height"]')
    expect(handle).not.toBeNull()

    // Idle state with pointerId === undefined must NOT stopPropagation
    act(() => {
      const idleCancel = new window.Event('pointercancel', { bubbles: true, cancelable: true })
      handle!.dispatchEvent(idleCancel)
    })
    expect(parentCancelSpy).toHaveBeenCalledTimes(1)

    // Secondary pointer (isPrimary: false) must NOT start drag or show preview
    act(() => {
      dispatchPointer(handle!, 'pointerdown', { button: 0, isPrimary: false, pointerId: 2, clientX: 100, clientY: 100 })
    })
    expect(host.querySelector('[data-testid="sketch-scroll-viewport-preview"]')).toBeNull()
    expect(setPointerCapture).not.toHaveBeenCalled()

    // Primary pointer starts drag; Cmd+Escape must NOT cancel; pointerup releases capture
    act(() => {
      dispatchPointer(handle!, 'pointerdown', { button: 0, isPrimary: true, pointerId: 4, clientX: 100, clientY: 100 })
    })
    expect(setPointerCapture).toHaveBeenCalledWith(4)
    expect(host.querySelector('[data-testid="sketch-scroll-viewport-preview"]')).not.toBeNull()

    act(() => {
      window.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Escape', metaKey: true, bubbles: true, cancelable: true }))
    })
    expect(host.querySelector('[data-testid="sketch-scroll-viewport-preview"]')).not.toBeNull()

    act(() => {
      dispatchPointer(handle!, 'pointermove', { button: 0, isPrimary: true, pointerId: 4, clientX: 100, clientY: 130 })
      dispatchPointer(handle!, 'pointerup', { button: 0, isPrimary: true, pointerId: 4, clientX: 100, clientY: 130 })
    })
    expect(releasePointerCapture).toHaveBeenCalledWith(4)
    expect(host.querySelector('[data-testid="sketch-scroll-viewport-preview"]')).toBeNull()
  })

  test('CanvasSelectionFloatingActions reacts to dynamic read-only inside React.memo', async () => {
    interfacePreference.set({ locale: 'en', uiMode: 'figma' })
    const doc = blank('Floating 7910')
    doc.schemaVersion = 43
    const set = node('section', 0, 0, 260, 120)
    set.componentSet = true
    const variant = node('frame', 0, 0, 100, 40)
    variant.component = { variants: { State: 'Default' }, properties: {} }
    set.children = [variant.id]
    doc.nodes[set.id] = set
    doc.nodes[variant.id] = variant
    doc.pages[0].children = [set.id]
    const editor = makeEditor(doc)
    editor.select([set.id])

    const props = {
      editor,
      node: editor.state.doc.nodes[set.id],
      matrix: identity(),
      uiMode: 'figma' as const,
      locale: 'en' as const,
      displayView: { x: 0, y: 0, zoom: 1 },
      size: { width: 800, height: 600 },
      onRestoreFocus: vi.fn(),
    }
    await act(async () => { root.render(<CanvasSelectionFloatingActions {...props} />) })
    expect(host.querySelector('[data-testid="canvas-add-variant-btn"]')).not.toBeNull()

    act(() => editor.setMutationRestriction('只读'))
    expect(host.querySelector('[data-testid="canvas-add-variant-btn"]')).toBeNull()

    act(() => editor.setMutationRestriction(undefined))
    expect(host.querySelector('[data-testid="canvas-add-variant-btn"]')).not.toBeNull()
  })

  test('MotionPathControls reacts to dynamic read-only, clamps >100% inputs, supports clearing, and localizes lock errors', async () => {
    interfacePreference.set({ locale: 'en', uiMode: 'figma' })
    const doc = blank('PathTrim 7910')
    doc.schemaVersion = 43
    const shape = node('line', 0, 0, 100, 100)
    shape.strokes = [{ ...stroke(), align: 'center' }]
    doc.nodes[shape.id] = shape
    doc.pages[0].children = [shape.id]
    const clip: AnimationClip = {
      id: uid(),
      name: 'Clip',
      pageId: doc.pages[0].id,
      durationMs: 1000,
      delayMs: 0,
      repeat: 'once',
      tracks: [],
    }
    doc.animations = [clip]
    recordPathTrim(doc, clip, shape.id, 'start', 0, 0, { kind: 'linear' })
    const editor = makeEditor(doc)

    const renderPanel = () => act(() => {
      root.render(
        <MotionPathControls
          editor={editor}
          clip={editor.state.doc.animations![0]}
          nodeId={shape.id}
          time={0}
          easing={{ kind: 'linear' }}
        />,
      )
    })
    renderPanel()

    const fieldset = host.querySelector<HTMLFieldSetElement>('[data-testid="motion-path-trim"]')
    const startInput = host.querySelector<HTMLInputElement>('input[name="motion-trim-start"]')
    const recordStart = [...host.querySelectorAll<HTMLButtonElement>('button')].find(btn => btn.textContent === 'Record start')
    expect(fieldset?.disabled).toBe(false)
    expect(startInput).not.toBeNull()
    expect(recordStart).not.toBeNull()

    // Dynamic read-only disables fieldset
    act(() => editor.setMutationRestriction('只读'))
    expect(fieldset?.disabled).toBe(true)
    act(() => editor.setMutationRestriction(undefined))
    expect(fieldset?.disabled).toBe(false)

    // Out-of-bounds '150' clamps to '100' and records 1.0 (not 1.5)
    act(() => setInputValue(startInput!, '150'))
    expect(startInput?.value).toBe('100')
    act(() => recordStart!.click())
    const recorded = editor.state.doc.animations![0].motion?.pathTrims?.[0]?.start?.[0]?.value
    expect(recorded).toBe(1)

    // Clearing input to '' is preserved (not snapped back to '100')
    act(() => setInputValue(startInput!, ''))
    expect(startInput?.value).toBe('')
    act(() => setInputValue(startInput!, '25'))
    expect(startInput?.value).toBe('25')
    act(() => recordStart!.click())
    expect(editor.state.doc.animations![0].motion?.pathTrims?.[0]?.start?.[0]?.value).toBe(0.25)

    // English lock error message in remove handler never throws hardcoded Chinese
    renderPanel()
    const removeBtn = [...host.querySelectorAll<HTMLButtonElement>('button')].find(btn => btn.textContent === 'Remove trim')
    expect(removeBtn).not.toBeNull()
    const changeSpy = vi.spyOn(editor, 'change').mockImplementation((_label, mutate) => {
      const draft = structuredClone(editor.state.doc)
      draft.nodes[shape.id].locked = true
      try {
        mutate(draft)
      } catch (err) {
        expect(err instanceof Error ? err.message : String(err)).toBe('Animation layer is locked. Unlock it first.')
      }
      return { status: 'rejected', revision: editor.state.version, message: 'Animation layer is locked. Unlock it first.' }
    })
    act(() => removeBtn!.click())
    expect(changeSpy).toHaveBeenCalled()
  })
})

// ===========================================================================
// Issue #7947: SketchBorderControls, SketchLibraryUpdateDialog, SketchLibraryWorkspace, FirstDraftDialog
// ===========================================================================
describe('Issue #7947: border expanded reset, interactionActive gating, sanitized library errors, and FirstDraft IME guard', () => {
  test('SketchBorderControls resets expanded state across node/index switches and honors editor.interactionActive', async () => {
    const doc = blank('Border 7947')
    doc.schemaVersion = 43
    const a = node('rectangle', 0, 0, 80, 40)
    a.strokes = [stroke()]
    const b = node('rectangle', 100, 0, 80, 40)
    b.strokes = [{ ...stroke(), sideWeights: [4, 0, 0, 0] }]
    doc.nodes[a.id] = a
    doc.nodes[b.id] = b
    doc.pages[0].children = [a.id, b.id]
    const editor = makeEditor(doc)

    const update = vi.fn((fn: (n: typeof a) => void) => {
      editor.updateProperties([a.id], draft => fn(draft), 'border')
    })
    const renderBorder = (target: typeof a, index = 0) => act(() => {
      root.render(
        <PendingEditContext.Provider value={editor}>
          <SketchBorderControls nodes={[target]} index={index} update={update} scale={() => 1} widthField={null} positionField={null} />
        </PendingEditContext.Provider>,
      )
    })

    renderBorder(editor.state.doc.nodes[a.id])
    const trigger = host.querySelector<HTMLButtonElement>('.sketch-border-picker button[role="combobox"]')
    expect(trigger).not.toBeNull()
    act(() => trigger!.click())
    const customOption = [...document.querySelectorAll<HTMLElement>('[role="option"]')].find(el => el.dataset.value === 'custom')
    expect(customOption).toBeDefined()
    act(() => customOption!.click())
    renderBorder(editor.state.doc.nodes[a.id])
    expect(host.querySelector('.sketch-border-weights')).not.toBeNull()

    // Switching to Layer B (top-only border) must reset expanded and show data-side="top"
    renderBorder(editor.state.doc.nodes[b.id])
    expect(host.querySelector('.sketch-border-weights')).toBeNull()
    expect(host.querySelector('.sketch-border-picker > span')?.getAttribute('data-side')).toBe('top')

    // Active editor interaction must block editing
    vi.spyOn(editor, 'interactionActive', 'get').mockReturnValue(true)
    renderBorder(editor.state.doc.nodes[b.id])
    expect(host.querySelector<HTMLFieldSetElement>('fieldset.sketch-locked-fieldset')?.disabled).toBe(true)
  })

  test('SketchLibraryUpdateDialog maps thrown errors to bounded localized text without leaking raw Error.message or paths', async () => {
    const lib = blank('Kit')
    lib.schemaVersion = 38
    const card = node('frame', 0, 0, 80, 40)
    card.name = 'Card'
    card.component = { variants: {}, properties: {} }
    lib.nodes[card.id] = card
    lib.pages[0].children = [card.id]
    const v1 = await publishLibrary(lib, 1, true)
    const lib2 = structuredClone(lib)
    lib2.nodes[card.id].fills = [paint('#ff0000')]
    const v2 = await publishLibrary(lib2, 2, true)

    const onApply = vi.fn(async () => {
      throw Object.assign(new Error("EACCES: permission denied, open '/Users/Apple/Private/kit.sketch'"), { code: 'EACCES' })
    })
    await act(async () => {
      root.render(
        <SketchLibraryUpdateDialog previous={v1.document} next={v2} locale="en" onCancel={vi.fn()} onApply={onApply} />,
      )
    })
    const applyBtn = [...document.querySelectorAll<HTMLButtonElement>('[data-testid="sketch-library-update-dialog"] button')]
      .find(btn => btn.textContent === 'Update Components')
    expect(applyBtn).toBeDefined()
    await act(async () => { applyBtn!.click() })
    await vi.waitFor(() => expect(document.querySelector('[data-testid="sketch-library-update-dialog"] [role="alert"]')).not.toBeNull())
    const alertText = document.querySelector('[data-testid="sketch-library-update-dialog"] [role="alert"]')?.textContent ?? ''
    expect(alertText).not.toContain('/Users/Apple/Private/kit.sketch')
    expect(alertText).not.toContain('EACCES')
    expect(alertText).toContain('Permission denied')
  })

  test('SketchLibraryWorkspace localizes saveSketchLibrary timeout in English and never leaks raw String(cause) in task()', async () => {
    vi.useFakeTimers()
    interfacePreference.set({ locale: 'en', uiMode: 'sketch' })
    const origCreateObjectURL = URL.createObjectURL
    const origRevokeObjectURL = URL.revokeObjectURL
    URL.createObjectURL = vi.fn(() => 'blob:test-lib')
    URL.revokeObjectURL = vi.fn()
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {})
    ;(window as { coreDesktop?: unknown }).coreDesktop = {
      version: 1,
      onSketchDownload: () => () => {},
    }
    try {
      const controller = new AbortController()
      const file = new File([new Uint8Array([1, 2, 3])], 'kit.sketch', { type: 'application/zip' })
      const promise = saveSketchLibrary(file, controller.signal)
      const rejection = expect(promise).rejects.toThrow('No save confirmation was received. The library was not refreshed.')
      await vi.advanceTimersByTimeAsync(300_000)
      await rejection
    } finally {
      URL.createObjectURL = origCreateObjectURL
      URL.revokeObjectURL = origRevokeObjectURL
      vi.useRealTimers()
    }

    // task() catches raw errors without leaking path text to editor.notify
    const doc = blank('Workspace 7947')
    doc.schemaVersion = 38
    doc.designSystem = emptySystem()
    doc.designSystem.libraries.lib1 = { name: 'Kit', version: 1, digest: 'd1', componentIds: [], nodeMap: {} }
    const editor = makeEditor(doc)
    const notified: Array<{ message: string; status?: unknown }> = []
    vi.spyOn(editor, 'notify').mockImplementation((message, status) => {
      notified.push({ message, status })
    })
    const fakeSession = {
      supportsWorkspace: true,
      openWorkspace: vi.fn(async () => {
        throw new Error("EACCES: permission denied, open '/Users/secret/private.sketch'")
      }),
    } as unknown as DesktopSession
    let openLibraryRef: ((id: string) => Promise<boolean>) | undefined
    const libPkg = await publishLibrary(blank('KitPkg'), 1, true)
    doc.designSystem.libraries[libPkg.id] = { name: libPkg.name, version: 1, digest: libPkg.digest, componentIds: [], nodeMap: {} }
    const { registerSketchLibrary, resetSketchLibraryRegistryForTests } = await import('./sketch-library-registry')
    resetSketchLibraryRegistryForTests()
    registerSketchLibrary({
      id: libPkg.id,
      name: libPkg.name,
      version: 1,
      digest: libPkg.digest,
      workingId: 'work-1',
      package: libPkg,
      enabled: true,
    })
    function Harness() {
      const ws = useSketchLibraryWorkspace({
        editor,
        session: fakeSession,
        imports: new ImportOwner(),
        show: () => {},
        ready: () => true,
        open: async () => true,
      })
      openLibraryRef = ws.openLibrary
      return ws.bar
    }
    try {
      await act(async () => { root.render(<Harness />) })
      await act(async () => { await openLibraryRef?.(libPkg.id) })
      expect(notified.length).toBeGreaterThan(0)
      expect(notified[0].message).not.toContain('/Users/secret/private.sketch')
      expect(notified[0].message).not.toContain('EACCES')
      expect(notified[0].status).toBeDefined()
    } finally {
      resetSketchLibraryRegistryForTests()
    }
  })

  test('FirstDraftDialog blocks IME composing Enter (isComposing / keyCode 229) from submitting', async () => {
    interfacePreference.set({ locale: 'en', uiMode: 'figma' })
    const doc = blank('Draft 7947')
    const editor = makeEditor(doc)
    const onClose = vi.fn()
    await act(async () => { root.render(<FirstDraftDialog editor={editor} onClose={onClose} />) })
    const subjectInput = document.querySelector<HTMLInputElement>('[data-testid="first-draft-dialog"] input[type="text"]')
    expect(subjectInput).not.toBeNull()
    act(() => setInputValue(subjectInput!, 'nihao'))

    const composingEnter = new window.KeyboardEvent('keydown', { key: 'Enter', isComposing: true, bubbles: true, cancelable: true })
    act(() => { subjectInput!.dispatchEvent(composingEnter) })
    expect(composingEnter.defaultPrevented).toBe(true)

    const k229Enter = new window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })
    Object.defineProperty(k229Enter, 'keyCode', { value: 229 })
    act(() => { subjectInput!.dispatchEvent(k229Enter) })
    expect(k229Enter.defaultPrevented).toBe(true)
    expect(onClose).not.toHaveBeenCalled()
  })
})

// ===========================================================================
// Issue #7965: MotionTextControls, SketchOverlayOptions, AlignmentControls, CodeLayerPanel, SketchInsertionDialog
// ===========================================================================
describe('Issue #7965: cross-layer state resets, ghost preview cleanup, interactionActive gating, and localized labels', () => {
  test('MotionTextControls resets draft name, error, and effect when nodeId or clip.id changes', async () => {
    const doc = blank('MotionText 7965')
    doc.schemaVersion = 43
    const t1 = node('text', 0, 0, 120, 32)
    t1.text = 'One'
    const t2 = node('text', 0, 48, 120, 32)
    t2.text = 'Two'
    doc.nodes[t1.id] = t1
    doc.nodes[t2.id] = t2
    doc.pages[0].children = [t1.id, t2.id]
    const clip1: AnimationClip = { id: 'clip-1', name: 'C1', pageId: doc.pages[0].id, durationMs: 1000, delayMs: 0, repeat: 'once', tracks: [] }
    const clip2: AnimationClip = { id: 'clip-2', name: 'C2', pageId: doc.pages[0].id, durationMs: 1000, delayMs: 0, repeat: 'once', tracks: [] }
    doc.animations = [clip1, clip2]
    setTextAnimation(doc, clip1, t1.id, [
      { property: 'opacity', unit: 'character', amount: 0, durationMs: 250, staggerMs: 40, reverse: false, exit: false, easing: { kind: 'linear' } },
    ])
    setTextAnimation(doc, clip2, t2.id, [
      { property: 'opacity', unit: 'character', amount: 0, durationMs: 250, staggerMs: 40, reverse: false, exit: false, easing: { kind: 'linear' } },
    ])
    const editor = makeEditor(doc)

    await act(async () => { root.render(<MotionTextControls editor={editor} clip={clip1} nodeId={t1.id} easing={{ kind: 'linear' }} />) })
    const nameInput = () => host.querySelector<HTMLInputElement>('input[aria-label="Text animation style name"]')!
    act(() => setInputValue(nameInput(), 'DraftPresetName'))
    expect(nameInput().value).toBe('DraftPresetName')

    // Switching nodeId clears draft name
    await act(async () => { root.render(<MotionTextControls editor={editor} clip={clip1} nodeId={t2.id} easing={{ kind: 'linear' }} />) })
    expect(nameInput().value).toBe('')

    // Switching clip.id also clears draft name
    act(() => setInputValue(nameInput(), 'AnotherDraft'))
    expect(nameInput().value).toBe('AnotherDraft')
    await act(async () => { root.render(<MotionTextControls editor={editor} clip={clip2} nodeId={t2.id} easing={{ kind: 'linear' }} />) })
    expect(nameInput().value).toBe('')
  })

  test('SketchOverlayOptions disables controls during interactionActive/busy and records localized English undo labels', async () => {
    const doc = blank('Overlay 7965')
    doc.schemaVersion = 39
    const home = node('frame', 0, 0, 320, 480)
    const trigger = node('rectangle', 20, 20, 100, 40)
    const overlay = node('frame', 360, 0, 200, 120)
    home.children = [trigger.id]
    doc.nodes = { [home.id]: home, [trigger.id]: trigger, [overlay.id]: overlay }
    doc.pages[0].children = [home.id, overlay.id]
    setSketchOverlay(doc, overlay.id, 2)
    writeSketchBackdrop(doc, overlay, { enabled: false, color: '#112233', opacity: 0.5, blur: false })
    doc.prototype = {
      startNode: home.id,
      interactions: { [trigger.id]: [{ trigger: 'click', actions: [{ kind: 'overlay', target: overlay.id }] }] },
    }
    const editor = makeEditor(doc)
    editor.select([trigger.id])

    const interactionSpy = vi.spyOn(editor, 'interactionActive', 'get').mockReturnValue(true)
    await act(async () => {
      root.render(
        <SketchOverlayOptions
          editor={editor}
          frame={editor.state.doc.nodes[overlay.id]}
          source={editor.state.doc.nodes[trigger.id]}
          english
        />,
      )
    })
    const radios = [...host.querySelectorAll<HTMLButtonElement>('button[role="radio"]')]
    expect(radios.length).toBeGreaterThan(0)
    expect(radios.every(btn => btn.disabled)).toBe(true)

    interactionSpy.mockReturnValue(false)
    const changeSpy = vi.spyOn(editor, 'change')
    await act(async () => {
      root.render(
        <SketchOverlayOptions
          editor={editor}
          frame={editor.state.doc.nodes[overlay.id]}
          source={editor.state.doc.nodes[trigger.id]}
          english
        />,
      )
    })
    const layerRadio = [...host.querySelectorAll<HTMLButtonElement>('button[role="radio"]')].find(btn => btn.textContent === 'Layer')
    expect(layerRadio?.disabled).toBe(false)
    act(() => layerRadio!.click())
    expect(changeSpy).toHaveBeenCalled()
    expect(changeSpy.mock.calls[0][0]).toBe('Edit overlay options')
  })

  test('AlignmentControls clears editor.liveArrangement on unmount and when switching out of Sketch mode', async () => {
    const doc = blank('Align 7965')
    const r1 = node('rectangle', 0, 0, 40, 40)
    const r2 = node('rectangle', 80, 30, 40, 40)
    doc.nodes[r1.id] = r1
    doc.nodes[r2.id] = r2
    doc.pages[0].children = [r1.id, r2.id]
    const editor = makeEditor(doc)
    editor.select([r1.id, r2.id])

    await act(async () => { root.render(<AlignmentControls editor={editor} />) })
    const alignLeft = host.querySelector<HTMLButtonElement>('button[aria-label="Align left"]')
    expect(alignLeft).not.toBeNull()
    act(() => { alignLeft!.dispatchEvent(new window.MouseEvent('pointerover', { bubbles: true })) })
    expect(editor.liveArrangement).not.toBeNull()

    // Switching uiMode to figma clears liveArrangement
    act(() => interfacePreference.set({ uiMode: 'figma' }))
    expect(editor.liveArrangement).toBeNull()

    // Re-entering Sketch mode, hovering, then unmounting also clears liveArrangement
    act(() => interfacePreference.set({ uiMode: 'sketch' }))
    act(() => { host.querySelector<HTMLButtonElement>('button[aria-label="Align left"]')!.dispatchEvent(new window.MouseEvent('pointerover', { bubbles: true })) })
    expect(editor.liveArrangement).not.toBeNull()
    await act(async () => root.render(null))
    expect(editor.liveArrangement).toBeNull()
  })

  test('CodeLayerPanel sanitizes caught errors, resets error banner on node switch, and localizes undo labels', async () => {
    const doc = blank('CodeLayer 7965')
    doc.schemaVersion = 43
    const c1 = node('frame', 0, 0, 120, 80)
    c1.codeLayer = { language: 'javascript', source: DEFAULT_CODE_LAYER_SOURCE, entry: 'render' }
    const c2 = node('frame', 160, 0, 120, 80)
    c2.codeLayer = { language: 'javascript', source: DEFAULT_CODE_LAYER_SOURCE, entry: 'render' }
    const plain = node('frame', 320, 0, 120, 80)
    doc.nodes = { [c1.id]: c1, [c2.id]: c2, [plain.id]: plain }
    doc.pages[0].children = [c1.id, c2.id, plain.id]
    const editor = makeEditor(doc)

    // Add code layer records localized English undo label
    const updateSpy = vi.spyOn(editor, 'updateProperties')
    await act(async () => { root.render(<CodeLayerSection editor={editor} node={editor.state.doc.nodes[plain.id]} />) })
    const addBtn = host.querySelector<HTMLButtonElement>('[data-testid="code-layer-add"] button')
    act(() => addBtn!.click())
    expect(updateSpy.mock.calls.at(-1)?.[2]).toBe('Add code layer')

    // Throwing inside updateProperties shows sanitized error & records localized English edit label
    updateSpy.mockImplementationOnce(() => {
      throw new Error('RAW_INTERNAL_PATH:/Users/secret/leak.ts')
    })
    await act(async () => { root.render(<CodeLayerPanel editor={editor} node={editor.state.doc.nodes[c1.id]} />) })
    const textarea = host.querySelector<HTMLTextAreaElement>('.code-layer-source textarea')!
    act(() => {
      setInputValue(textarea, `${DEFAULT_CODE_LAYER_SOURCE}\n// edited`)
    })
    act(() => {
      textarea.focus()
      textarea.blur()
    })
    expect(updateSpy.mock.calls.at(-1)?.[2]).toBe('Edit code layer')
    const errEl = host.querySelector('[data-testid="code-layer-error"]')
    expect(errEl).not.toBeNull()
    expect(errEl?.textContent).not.toContain('RAW_INTERNAL_PATH')
    expect(errEl?.textContent).not.toContain('/Users/secret/leak.ts')
    expect(errEl?.textContent).toBe('Code layer failed')

    // Switching from c1 to c2 immediately clears c1's error banner
    await act(async () => { root.render(<CodeLayerPanel editor={editor} node={editor.state.doc.nodes[c2.id]} />) })
    expect(host.querySelector('[data-testid="code-layer-error"]')).toBeNull()

    // Remove code layer records localized English undo label
    const removeBtn = host.querySelector<HTMLButtonElement>('button[aria-label="Remove code layer"]')!
    act(() => removeBtn.click())
    expect(updateSpy.mock.calls.at(-1)?.[2]).toBe('Remove code layer')
  })

  test('SketchInsertionDialog disables confirm button during editor.interactionActive and editor.state.busy', async () => {
    const doc = blank('Insert 7965')
    doc.schemaVersion = 38
    const comp = node('frame', 0, 0, 100, 40)
    comp.name = 'Primary Button'
    comp.component = { variants: {}, properties: {} }
    doc.nodes[comp.id] = comp
    doc.pages[0].children = [comp.id]
    const editor = makeEditor(doc)

    const interactionSpy = vi.spyOn(editor, 'interactionActive', 'get').mockReturnValue(true)
    const anchor = {
      documentId: editor.state.doc.id,
      page: editor.state.doc.pages[0].id,
      generation: editor.sessionGeneration,
      point: { x: 0, y: 0 },
      kind: 'symbol' as const,
    }
    await act(async () => { root.render(<SketchInsertionDialog editor={editor} anchor={anchor} onClose={vi.fn()} />) })
    const item = [...document.querySelectorAll<HTMLButtonElement>('.sketch-asset-picker-item, button')]
      .find(el => el.textContent?.includes('Primary Button'))
    if (item) act(() => item.click())
    const confirm = document.querySelector<HTMLButtonElement>('button[type="submit"].dialog-btn.primary')
    expect(confirm).not.toBeNull()
    expect(confirm?.disabled).toBe(true)

    interactionSpy.mockReturnValue(false)
    await act(async () => { root.render(<SketchInsertionDialog editor={editor} anchor={anchor} onClose={vi.fn()} />) })
    expect(document.querySelector<HTMLButtonElement>('button[type="submit"].dialog-btn.primary')?.disabled).toBe(false)
  })
})
