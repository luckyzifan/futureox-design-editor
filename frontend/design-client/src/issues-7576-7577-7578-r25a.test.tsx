// @vitest-environment jsdom
import { act, useSyncExternalStore } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { AlignmentControls, FlipControls } from './AlignmentControls'
import { alignmentAvailability, alignSelection, canTidySelection, previewAlignment, previewTidy, tidySelection } from './alignment-availability'
import { BoardPanel } from './BoardPanel'
import { boardObjects } from './board-tools'
import { CanvasSelectionFloatingActions } from './CanvasSelectionFloatingActions'
import { CodeLayerPanel, CodeLayerSection, DEFAULT_CODE_LAYER_SOURCE } from './CodeLayerPanel'
import * as codeLayerSandbox from './code-layer-sandbox'
import { DesignStatusToggle } from './DesignStatusToggle'
import { emptySystem } from './design-system'
import { readyForDevelopment, setDevStatus } from './dev-status'
import { Editor } from './engine'
import { resetFigmaDevMode, setFigmaDevMode } from './figma-dev-mode'
import { interfacePreference } from './interface-preference'
import { blank, node, paint, stroke, type DesignDocument, type DesignNode } from './model'
import { PendingEditContext } from './pending-edit-context'
import { hasPendingEdits } from './pending-edits'
import { SketchBorderControls, setSketchBorderWidth } from './SketchBorderControls'
import { defaultSketchFade, SketchFadeSection } from './SketchFadeSection'
import { createSpecification } from './specifications'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let root: Root | undefined
let host: HTMLDivElement | undefined
const editors: Editor[] = []

function makeEditor(doc: DesignDocument) {
  const editor = new Editor(doc)
  editors.push(editor)
  return editor
}

function setInputValue(el: HTMLInputElement | HTMLTextAreaElement, value: string) {
  const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype
  const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set
  setter?.call(el, value)
  el.dispatchEvent(new Event('input', { bubbles: true }))
}

function addExternalLibraryPage(doc: DesignDocument, pageName = 'External Kit'): string {
  const pageId = crypto.randomUUID()
  if (doc.schemaVersion < 38) doc.schemaVersion = 38
  doc.pages.push({ id: pageId, name: pageName, children: [], background: '#ffffff' })
  doc.designSystem ??= emptySystem()
  doc.designSystem.libraries['ext-lib-1'] = {
    name: pageName,
    version: 1,
    digest: 'sha256:0000',
    componentIds: [],
    nodeMap: {},
    pageId,
  }
  return pageId
}

beforeEach(() => {
  localStorage.clear()
  interfacePreference.reset()
  resetFigmaDevMode()
  if (typeof globalThis.ResizeObserver !== 'function') {
    globalThis.ResizeObserver = class {
      observe() {}
      unobserve() {}
      disconnect() {}
    } as typeof ResizeObserver
  }
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null)
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
})

afterEach(async () => {
  if (root) {
    const activeRoot = root
    await act(async () => { activeRoot.unmount() })
  }
  root = undefined
  host?.remove()
  host = undefined
  editors.splice(0).forEach(editor => editor.dispose())
  resetFigmaDevMode()
  interfacePreference.reset()
  localStorage.clear()
  document.body.replaceChildren()
  vi.restoreAllMocks()
})

describe('#7576: SketchBorderControls & SketchFadeSection', () => {
  test('SketchBorderControls unbinds strokes.<i>.width and strokeWeights.* on helper, preset, and custom 4-side edits', async () => {
    interfacePreference.set({ uiMode: 'sketch', locale: 'zh-CN' })
    const doc = blank('Border Bindings')
    doc.schemaVersion = 38
    doc.designSystem = emptySystem()
    doc.designSystem.collections.col = { name: 'Tokens', modes: ['Default'], defaultMode: 'Default' }
    doc.designSystem.variables['var-border-w'] = { name: 'border/w', kind: 'number', collection: 'col', values: { Default: 8 } }
    doc.designSystem.variables['var-top-w'] = { name: 'border/top', kind: 'number', collection: 'col', values: { Default: 9 } }
    doc.designSystem.variables['var-stroke-c'] = { name: 'border/color', kind: 'color', collection: 'col', values: { Default: '#224466' } }

    const rectA = node('rectangle', 0, 0, 100, 80)
    rectA.strokes = [{ ...stroke('#224466', 8) }]
    rectA.bindings = { 'strokes.0.width': 'var-border-w', 'strokes.0.paint.color': 'var-stroke-c' }

    const rectB = node('rectangle', 140, 0, 100, 80)
    rectB.strokes = [{ ...stroke('#224466', 8), sideWeights: [8, 4, 4, 4] }]
    rectB.bindings = {
      'strokes.0.width': 'var-border-w',
      'strokeWeights.0': 'var-top-w',
      'strokes.0.paint.color': 'var-stroke-c',
    }

    const rectC = node('rectangle', 280, 0, 100, 80)
    rectC.strokes = [{ ...stroke('#224466', 8) }]
    rectC.bindings = { 'strokes.0.width': 'var-border-w', 'strokeWeights.0': 'var-top-w' }

    doc.nodes = { [rectA.id]: rectA, [rectB.id]: rectB, [rectC.id]: rectC }
    doc.pages[0].children = [rectA.id, rectB.id, rectC.id]
    const editor = makeEditor(doc)

    // 1. setSketchBorderWidth helper unbinds strokes.0.width so Rust WASM keeps width=2.
    editor.updateProperties([rectA.id], n => setSketchBorderWidth(n, 0, 2), '修改描边宽度')
    expect(editor.state.doc.nodes[rectA.id].strokes[0].width).toBe(2)
    expect(editor.state.doc.nodes[rectA.id].bindings?.['strokes.0.width']).toBeUndefined()
    expect(editor.state.doc.nodes[rectA.id].bindings?.['strokes.0.paint.color']).toBe('var-stroke-c')

    // 2. Custom four-side MixedNumberField edit unbinds strokes.0.width & strokeWeights.0.
    await act(async () => {
      root!.render(
        <PendingEditContext.Provider value={editor}>
          <SketchBorderControls
            nodes={[editor.state.doc.nodes[rectB.id]]}
            index={0}
            update={(fn, label) => editor.updateProperties([rectB.id], fn, label)}
            scale={() => 1}
            widthField={null}
            positionField={null}
          />
        </PendingEditContext.Provider>,
      )
    })
    const topInput = host!.querySelector<HTMLInputElement>('input[aria-label="上边粗细"]')!
    expect(topInput).not.toBeNull()
    await act(async () => {
      topInput.focus()
      setInputValue(topInput, '3')
      topInput.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
    })
    const afterB = editor.state.doc.nodes[rectB.id]
    expect(afterB.strokes[0].sideWeights).toEqual([3, 4, 4, 4])
    expect(afterB.strokes[0].width).toBe(4)
    expect(afterB.bindings?.['strokes.0.width']).toBeUndefined()
    expect(afterB.bindings?.['strokeWeights.0']).toBeUndefined()
    expect(afterB.bindings?.['strokes.0.paint.color']).toBe('var-stroke-c')

    // 3. Switching border side preset unbinds strokes.0.width & strokeWeights.*.
    await act(async () => {
      root!.render(
        <PendingEditContext.Provider value={editor}>
          <SketchBorderControls
            nodes={[editor.state.doc.nodes[rectC.id]]}
            index={0}
            update={(fn, label) => editor.updateProperties([rectC.id], fn, label)}
            scale={() => 1}
            widthField={null}
            positionField={null}
          />
        </PendingEditContext.Provider>,
      )
    })
    const picker = host!.querySelector<HTMLButtonElement>('button[role="combobox"][aria-label="边框 1 边"]')!
    await act(async () => { picker.click() })
    await act(async () => {
      document.querySelector<HTMLButtonElement>('[role="listbox"][aria-label="边框 1 边"] [role="option"][data-value="top"]')!.click()
    })
    const afterC = editor.state.doc.nodes[rectC.id]
    // Rust resolved initial strokeWeights.0 = 9 (var-top-w) vs width = 8, so max weight is 9 and switching to 'top' keeps 9 while unbinding both.
    expect(afterC.strokes[0].sideWeights).toEqual([9, 0, 0, 0])
    expect(afterC.strokes[0].width).toBe(9)
    expect(afterC.bindings?.['strokes.0.width']).toBeUndefined()
    expect(afterC.bindings?.['strokeWeights.0']).toBeUndefined()
  })

  test('SketchBorderControls supports multi-select +2 relative arithmetic and blocks readOnly, Sketch locks, and protected pages', async () => {
    interfacePreference.set({ uiMode: 'sketch', locale: 'zh-CN' })
    const doc = blank('Border Multi & Guards')
    doc.schemaVersion = 38
    const a = node('rectangle', 0, 0, 80, 60)
    a.strokes = [{ ...stroke('#111111', 4), sideWeights: [2, 4, 4, 4] }]
    const b = node('rectangle', 100, 0, 80, 60)
    b.strokes = [{ ...stroke('#111111', 6), sideWeights: [6, 4, 4, 4] }]
    const lockedParent = node('frame', 220, 0, 120, 100)
    lockedParent.locked = true
    const lockedChild = node('rectangle', 10, 10, 60, 40)
    lockedChild.strokes = [{ ...stroke('#111111', 4), sideWeights: [2, 2, 4, 4] }]
    lockedParent.children = [lockedChild.id]

    const libPageId = addExternalLibraryPage(doc)
    const libRect = node('rectangle', 0, 0, 80, 60)
    libRect.strokes = [{ ...stroke('#111111', 4), sideWeights: [2, 2, 4, 4] }]
    doc.pages.find(p => p.id === libPageId)!.children = [libRect.id]

    doc.nodes = { [a.id]: a, [b.id]: b, [lockedParent.id]: lockedParent, [lockedChild.id]: lockedChild, [libRect.id]: libRect }
    doc.pages[0].children = [a.id, b.id, lockedParent.id]
    const editor = makeEditor(doc)

    const renderControls = async (nodes: DesignNode[]) => {
      await act(async () => {
        root!.render(
          <PendingEditContext.Provider value={editor}>
            <SketchBorderControls
              nodes={nodes}
              index={0}
              update={(fn, label) => editor.updateProperties(nodes.map(n => n.id), fn, label)}
              scale={() => 1}
              widthField={null}
              positionField={null}
            />
          </PendingEditContext.Provider>,
        )
      })
    }

    // Multi-select relative arithmetic (+2): 2 -> 4, 6 -> 8.
    await renderControls([editor.state.doc.nodes[a.id], editor.state.doc.nodes[b.id]])
    const topField = host!.querySelector<HTMLInputElement>('input[aria-label="上边粗细"]')!
    expect(topField.disabled).toBe(false)
    await act(async () => {
      topField.focus()
      setInputValue(topField, '+2')
      topField.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
    })
    expect(editor.state.doc.nodes[a.id].strokes[0].sideWeights?.[0]).toBe(4)
    expect(editor.state.doc.nodes[b.id].strokes[0].sideWeights?.[0]).toBe(8)

    // Read-only disables both picker and custom 4-side inputs.
    editor.setMutationRestriction('Viewer read-only')
    await renderControls([editor.state.doc.nodes[a.id]])
    expect(host!.querySelector<HTMLInputElement>('input[aria-label="上边粗细"]')!.disabled).toBe(true)
    expect(host!.querySelector<HTMLButtonElement>('button[role="combobox"][aria-label="边框 1 边"]')!.disabled).toBe(true)
    editor.setMutationRestriction(undefined)

    // Sketch ancestor-locked layer disables picker and inputs.
    await renderControls([editor.state.doc.nodes[lockedChild.id]])
    expect(host!.querySelector<HTMLInputElement>('input[aria-label="上边粗细"]')!.disabled).toBe(true)
    expect(host!.querySelector<HTMLButtonElement>('button[role="combobox"][aria-label="边框 1 边"]')!.disabled).toBe(true)

    // External read-only library page disables controls and refuses mutation.
    editor.switchPage(libPageId)
    await renderControls([editor.state.doc.nodes[libRect.id]])
    const libTop = host!.querySelector<HTMLInputElement>('input[aria-label="上边粗细"]')!
    expect(libTop.disabled).toBe(true)
    expect(host!.querySelector<HTMLButtonElement>('button[role="combobox"][aria-label="边框 1 边"]')!.disabled).toBe(true)
    await act(async () => {
      setInputValue(libTop, '12')
      libTop.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
    })
    expect(editor.state.doc.nodes[libRect.id].strokes[0].sideWeights).toEqual([2, 2, 4, 4])
  })

  test('SketchFadeSection blocks readOnly, Sketch lock, and protected pages; closes locked portal; preserves zero-width negative control', async () => {
    interfacePreference.set({ uiMode: 'sketch', locale: 'zh-CN' })
    const doc = blank('Fade Portal Guards')
    doc.schemaVersion = 38
    const shapeA = node('rectangle', 0, 0, 120, 80)
    shapeA.sketchFade = defaultSketchFade()
    const shapeB = node('rectangle', 160, 0, 120, 80)
    shapeB.locked = true
    shapeB.sketchFade = defaultSketchFade()

    const libPageId = addExternalLibraryPage(doc)
    const libShape = node('rectangle', 0, 0, 120, 80)
    doc.pages.find(p => p.id === libPageId)!.children = [libShape.id]

    doc.nodes = { [shapeA.id]: shapeA, [shapeB.id]: shapeB, [libShape.id]: libShape }
    doc.pages[0].children = [shapeA.id, shapeB.id]
    const editor = makeEditor(doc)

    function FadeHost({ targetId }: { targetId: string }) {
      const snap = useSyncExternalStore(editor.subscribe, editor.panelSnapshot)
      const target = snap.doc.nodes[targetId]
      return (
        <PendingEditContext.Provider value={editor}>
          <SketchFadeSection
            editor={editor}
            doc={snap.doc}
            node={target}
            update={(fn, label) => editor.updateProperties([target.id], fn, label)}
          />
        </PendingEditContext.Provider>
      )
    }

    const renderFade = async (targetId: string) => {
      await act(async () => {
        root!.render(<FadeHost targetId={targetId} />)
      })
    }

    // 1. Open popup on unlocked shapeA; zero-width track click preserves [0, 1] negative control.
    await renderFade(shapeA.id)
    const editBtn = host!.querySelector<HTMLButtonElement>('button[aria-label="编辑渐隐"]')!
    expect(editBtn.disabled).toBe(false)
    await act(async () => { editBtn.click() })
    const popup = document.querySelector<HTMLElement>('.sketch-fade-popup')!
    expect(popup).not.toBeNull()
    const track = popup.querySelector<HTMLElement>('.sketch-fade-track')!
    vi.spyOn(track, 'getBoundingClientRect').mockReturnValue({
      left: 0, top: 0, right: 0, bottom: 12, width: 0, height: 12, x: 0, y: 0, toJSON: () => ({}),
    } as DOMRect)
    await act(async () => { track.dispatchEvent(new MouseEvent('click', { bubbles: true, clientX: 0 })) })
    expect(editor.state.doc.nodes[shapeA.id].sketchFade?.stops.map(s => s.position)).toEqual([0, 1])

    // 2. Positive control: selecting locked shapeB while unlocked shapeA owns the floating panel keeps shapeA's panel open,
    // while shapeB's own section controls are disabled.
    await renderFade(shapeB.id)
    expect(document.querySelector('.sketch-fade-popup')?.getAttribute('data-panel-owner')).toBe(shapeA.id)
    expect(host!.querySelector<HTMLInputElement>('input[aria-label="启用渐隐"]')!.disabled).toBe(true)
    expect(host!.querySelector<HTMLButtonElement>('button[aria-label="移除渐隐"]')!.disabled).toBe(true)
    expect(host!.querySelector<HTMLButtonElement>('button[aria-label="编辑渐隐"]')!.disabled).toBe(true)

    // 3. Locking shapeA immediately closes the body-portaled popup and clears sketchFadeEdit (zero escaped controls!).
    await act(async () => { editor.update([shapeA.id], { locked: true }, 'lock shapeA') })
    await renderFade(shapeA.id)
    expect(document.querySelector('.sketch-fade-popup')).toBeNull()
    expect(editor.state.sketchFadeEdit).toBeUndefined()
    expect(host!.querySelector<HTMLButtonElement>('button[aria-label="编辑渐隐"]')!.disabled).toBe(true)

    // 4. Unlock shapeA, activate editor.readOnly: controls disabled, clicking Edit Fade never sets sketchFadeEdit or opens popup.
    await act(async () => {
      editor.update([shapeA.id], { locked: false }, 'unlock shapeA')
      editor.setMutationRestriction('Viewer read-only')
    })
    await renderFade(shapeA.id)
    const roEditBtn = host!.querySelector<HTMLButtonElement>('button[aria-label="编辑渐隐"]')!
    expect(roEditBtn.disabled).toBe(true)
    expect(host!.querySelector<HTMLInputElement>('input[aria-label="启用渐隐"]')!.disabled).toBe(true)
    expect(host!.querySelector<HTMLButtonElement>('button[aria-label="移除渐隐"]')!.disabled).toBe(true)
    await act(async () => { roEditBtn.click() })
    expect(editor.state.sketchFadeEdit).toBeUndefined()
    expect(document.querySelector('.sketch-fade-popup')).toBeNull()
    await act(async () => { editor.setMutationRestriction(undefined) })

    // 5. External read-only library page: Add Fade (+) disabled and refuses to add sketchFade.
    await act(async () => { editor.switchPage(libPageId) })
    await renderFade(libShape.id)
    const addBtn = host!.querySelector<HTMLButtonElement>('button[aria-label="添加渐隐"]')!
    expect(addBtn.disabled).toBe(true)
    expect(host!.querySelector<HTMLInputElement>('input[aria-label="启用渐隐"]')!.disabled).toBe(true)
    await act(async () => { addBtn.click() })
    expect(editor.state.doc.nodes[libShape.id].sketchFade).toBeUndefined()
    expect(editor.state.sketchFadeEdit).toBeUndefined()
  })
})

describe('#7577: AlignmentControls, alignment-availability & CanvasSelectionFloatingActions', () => {
  test('readOnly and external library pages disable align/distribute/tidy/flip and never leak editor.liveArrangement', async () => {
    interfacePreference.set({ uiMode: 'figma', locale: 'zh-CN' })
    const doc = blank('Align Guards')
    const r1 = node('rectangle', 0, 0, 40, 40)
    const r2 = node('rectangle', 100, 0, 40, 40)
    const r3 = node('rectangle', 240, 0, 40, 40)
    const libPageId = addExternalLibraryPage(doc)
    const libA = node('rectangle', 0, 0, 40, 40)
    const libB = node('rectangle', 100, 0, 40, 40)
    const libC = node('rectangle', 240, 0, 40, 40)
    doc.pages.find(p => p.id === libPageId)!.children = [libA.id, libB.id, libC.id]
    doc.nodes = { [r1.id]: r1, [r2.id]: r2, [r3.id]: r3, [libA.id]: libA, [libB.id]: libB, [libC.id]: libC }
    doc.pages[0].children = [r1.id, r2.id, r3.id]
    const editor = makeEditor(doc)
    editor.select([r1.id, r2.id, r3.id])

    expect(alignmentAvailability(editor)).toEqual({ align: true, distribute: true })
    expect(canTidySelection(editor)).toBe(true)

    await act(async () => root!.render(<AlignmentControls editor={editor} compact />))
    const tidy = document.querySelector<HTMLButtonElement>('button[aria-label="整理"]')!
    const hover = () => act(() => { tidy.dispatchEvent(new MouseEvent('pointerover', {bubbles:true})) })
    hover()
    expect(editor.liveArrangement).toBeTruthy()
    act(() => { tidy.dispatchEvent(new MouseEvent('pointerout', {bubbles:true})) })
    expect(editor.liveArrangement).toBeNull()
    hover()
    expect(editor.liveArrangement).toBeTruthy()
    // Read-only mode: all align/distribute/tidy/flip disabled, hover/preview never leaks liveArrangement.
    act(() => editor.setMutationRestriction('Viewer read-only'))
    expect(tidy.disabled).toBe(true)
    expect(editor.liveArrangement).toBeNull()
    expect(alignmentAvailability(editor)).toEqual({ align: false, distribute: false })
    expect(canTidySelection(editor)).toBe(false)
    await act(async () => {
      root!.render(
        <>
          <AlignmentControls editor={editor} compact />
          <FlipControls editor={editor} />
        </>,
      )
    })
    const buttons = [...host!.querySelectorAll<HTMLButtonElement>('button')]
    expect(buttons.length).toBeGreaterThanOrEqual(11)
    expect(buttons.every(btn => btn.disabled)).toBe(true)
    const tidyBtn = host!.querySelector<HTMLButtonElement>('button[aria-label="整理"]')!
    await act(async () => {
      tidyBtn.dispatchEvent(new MouseEvent('pointerenter', { bubbles: true }))
      previewTidy(editor)
      previewAlignment(editor, 'x', 'start')
    })
    expect(editor.liveArrangement).toBeNull()
    tidySelection(editor)
    alignSelection(editor, 'x', 'start')
    expect(editor.state.doc.nodes[r2.id].transform[4]).toBe(100)
    editor.setMutationRestriction(undefined)

    // External read-only library page: fail closed on align/tidy/flip and never mutate libB.
    editor.switchPage(libPageId)
    editor.select([libA.id, libB.id, libC.id])
    expect(alignmentAvailability(editor)).toEqual({ align: false, distribute: false })
    expect(canTidySelection(editor)).toBe(false)
    await act(async () => {
      root!.render(
        <>
          <AlignmentControls editor={editor} compact />
          <FlipControls editor={editor} />
        </>,
      )
    })
    expect([...host!.querySelectorAll<HTMLButtonElement>('button')].every(btn => btn.disabled)).toBe(true)
    previewTidy(editor)
    expect(editor.liveArrangement).toBeNull()
    tidySelection(editor)
    expect(editor.state.doc.nodes[libB.id].transform[4]).toBe(100)
  })

  test('Sketch Alt/Option never enables align buttons on locked children or readOnly, while enabling unlocked child in frame', async () => {
    interfacePreference.set({ uiMode: 'sketch', locale: 'zh-CN' })
    const doc = blank('Sketch Alt Align')
    const frame = node('frame', 0, 0, 300, 200)
    const lockedChild = node('rectangle', 20, 20, 40, 40)
    lockedChild.locked = true
    const unlockedChild = node('rectangle', 80, 20, 40, 40)
    frame.children = [lockedChild.id, unlockedChild.id]

    const lockedFrame = node('frame', 400, 0, 300, 200)
    lockedFrame.locked = true
    const ancestorLockedChild = node('rectangle', 20, 20, 40, 40)
    lockedFrame.children = [ancestorLockedChild.id]

    doc.nodes = {
      [frame.id]: frame,
      [lockedChild.id]: lockedChild,
      [unlockedChild.id]: unlockedChild,
      [lockedFrame.id]: lockedFrame,
      [ancestorLockedChild.id]: ancestorLockedChild,
    }
    doc.pages[0].children = [frame.id, lockedFrame.id]
    const editor = makeEditor(doc)

    const alignButtons = () => ['左对齐', '水平居中', '右对齐', '顶对齐', '垂直居中', '底对齐']
      .map(label => host!.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`)!)

    // 1. Directly locked child + Alt held -> all 6 align buttons remain disabled.
    editor.select([lockedChild.id])
    await act(async () => { root!.render(<AlignmentControls editor={editor} compact />) })
    await act(async () => { window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Alt', altKey: true })) })
    expect(alignButtons().every(btn => btn.disabled)).toBe(true)

    // 2. Ancestor-locked child + Alt held -> all 6 align buttons remain disabled.
    editor.select([ancestorLockedChild.id])
    await act(async () => { root!.render(<AlignmentControls editor={editor} compact />) })
    expect(alignButtons().every(btn => btn.disabled)).toBe(true)

    // 3. Positive control: unlocked child inside unlocked frame + Alt held -> all 6 align buttons enabled.
    editor.select([unlockedChild.id])
    await act(async () => { root!.render(<AlignmentControls editor={editor} compact />) })
    expect(alignButtons().every(btn => !btn.disabled)).toBe(true)

    // 4. Read-only + unlocked child + Alt held -> all 6 align buttons disabled.
    editor.setMutationRestriction('Viewer read-only')
    await act(async () => { root!.render(<AlignmentControls editor={editor} compact />) })
    expect(alignButtons().every(btn => btn.disabled)).toBe(true)
  })

  test('CanvasSelectionFloatingActions hides Sketch add-variant in readOnly/locked and hides both Figma & Sketch add-variant on external library pages', async () => {
    const doc = blank('Floating Actions Guards')
    const makeCompSet = (name: string) => {
      const set = node('frame', 20, 20, 180, 120)
      set.name = name
      set.componentSet = true
      const v1 = node('frame', 10, 10, 80, 40)
      v1.name = 'State=Default'
      v1.component = { variants: { State: 'Default' }, properties: {} }
      set.children = [v1.id]
      return { set, v1 }
    }
    const normal = makeCompSet('NormalSet')
    const lockedSet = makeCompSet('LockedSet')
    lockedSet.set.locked = true
    const libPageId = addExternalLibraryPage(doc)
    const lib = makeCompSet('ExternalSet')
    doc.pages.find(p => p.id === libPageId)!.children = [lib.set.id]

    for (const n of [normal.set, normal.v1, lockedSet.set, lockedSet.v1, lib.set, lib.v1]) doc.nodes[n.id] = n
    doc.pages[0].children = [normal.set.id, lockedSet.set.id]
    const editor = makeEditor(doc)

    const renderFloating = async (target: DesignNode, uiMode: 'figma' | 'sketch') => {
      await act(async () => {
        editor.select([target.id])
        root!.render(
          <CanvasSelectionFloatingActions
            editor={editor}
            node={editor.state.doc.nodes[target.id]}
            matrix={[1, 0, 0, 1, 20, 20]}
            uiMode={uiMode}
            locale="zh-CN"
            displayView={{ x: 0, y: 0, zoom: 1 }}
            size={{ width: 800, height: 600 }}
            onRestoreFocus={() => {}}
          />,
        )
      })
    }

    // Positive controls on normal writable page.
    await renderFloating(normal.set, 'figma')
    expect(host!.querySelector('[data-figma-add-variant]')).not.toBeNull()
    await renderFloating(normal.set, 'sketch')
    expect(host!.querySelector('[data-sketch-add-variant]')).not.toBeNull()

    // Read-only hides both Sketch and Figma add-variant buttons.
    editor.setMutationRestriction('Viewer read-only')
    await renderFloating(normal.set, 'sketch')
    expect(host!.querySelector('[data-sketch-add-variant]')).toBeNull()
    await renderFloating(normal.set, 'figma')
    expect(host!.querySelector('[data-figma-add-variant]')).toBeNull()
    editor.setMutationRestriction(undefined)

    // Locked component set hides Sketch add-variant button.
    await renderFloating(lockedSet.set, 'sketch')
    expect(host!.querySelector('[data-sketch-add-variant]')).toBeNull()

    // External read-only library page hides BOTH Figma and Sketch add-variant buttons (and Figma multi-edit).
    await act(async () => { editor.switchPage(libPageId) })
    await renderFloating(lib.set, 'figma')
    expect(host!.querySelector('[data-figma-add-variant]')).toBeNull()
    expect(host!.querySelector('.canvas-multi-edit-variants')).toBeNull()
    await renderFloating(lib.set, 'sketch')
    expect(host!.querySelector('[data-sketch-add-variant]')).toBeNull()
  })
})

describe('#7578: BoardPanel, dev-status, DesignStatusToggle & CodeLayerPanel', () => {
  test('BoardPanel unbinds fills.0.color on sticky swatch click, guards readOnly/protected pages, and ConnectorInspector filters hidden & opposite targets', async () => {
    interfacePreference.set({ uiMode: 'figma', locale: 'en' })
    const doc = blank('Board & Connector')
    doc.schemaVersion = 10
    doc.designSystem = emptySystem()
    doc.designSystem.collections.col = { name: 'Sticky', modes: ['Default'], defaultMode: 'Default' }
    doc.designSystem.variables['var-sticky-bg'] = { name: 'sticky/yellow', kind: 'color', collection: 'col', values: { Default: '#fef08a' } }
    doc.designSystem.variables['var-op'] = { name: 'sticky/op', kind: 'number', collection: 'col', values: { Default: 0.9 } }

    const stickyObj = boardObjects('sticky', { x: 20, y: 20, width: 160, height: 160 }, 'en')
    for (const n of stickyObj.nodes) doc.nodes[n.id] = n
    const sticky = doc.nodes[stickyObj.root]
    sticky.fills = [paint('#fef08a')]
    sticky.bindings = { 'fills.0.color': 'var-sticky-bg', opacity: 'var-op' }

    const boxA = node('rectangle', 240, 20, 80, 60); boxA.name = 'Visible Box A'
    const boxB = node('rectangle', 420, 20, 80, 60); boxB.name = 'Visible Box B'
    const hiddenBox = node('rectangle', 240, 140, 80, 60); hiddenBox.name = 'Hidden Box'; hiddenBox.visible = false
    const hiddenFrame = node('frame', 420, 140, 120, 100); hiddenFrame.name = 'Hidden Frame'; hiddenFrame.visible = false
    const hiddenChild = node('rectangle', 10, 10, 40, 40); hiddenChild.name = 'Child In Hidden Frame'
    hiddenFrame.children = [hiddenChild.id]

    const conn = node('vector', 280, 50, 140, 10)
    conn.name = 'Connector'
    conn.connector = {
      style: 'elbow',
      from: { point: { x: 280, y: 50 }, nodeId: boxA.id, anchor: { x: 0.5, y: 0.5 } },
      to: { point: { x: 420, y: 50 } },
    }
    doc.nodes[conn.id] = conn

    const spec = createSpecification('en', { x: 20, y: 240 })
    spec.text = '# Spec body'

    const libPageId = addExternalLibraryPage(doc)
    const libStickyObj = boardObjects('sticky', { x: 20, y: 20, width: 160, height: 160 }, 'en')
    for (const n of libStickyObj.nodes) doc.nodes[n.id] = n
    doc.nodes[libStickyObj.root].fills = [paint('#fef08a')]
    doc.pages.find(p => p.id === libPageId)!.children = [libStickyObj.root]

    for (const n of [boxA, boxB, hiddenBox, hiddenFrame, hiddenChild, spec]) doc.nodes[n.id] = n
    doc.pages[0].children = [sticky.id, boxA.id, boxB.id, hiddenBox.id, hiddenFrame.id, conn.id, spec.id]
    const editor = makeEditor(doc)

    // 1. Clicking green sticky swatch unbinds fills.0.color so Rust WASM keeps #B3EFBD while preserving opacity binding.
    await act(async () => { root!.render(<BoardPanel editor={editor} node={editor.state.doc.nodes[sticky.id]} />) })
    const greenSwatch = host!.querySelector<HTMLButtonElement>('[data-testid="sticky-swatch-b3efbd"]')!
    expect(greenSwatch.disabled).toBe(false)
    await act(async () => { greenSwatch.click() })
    expect(editor.state.doc.nodes[sticky.id].fills[0].color.toUpperCase()).toBe('#B3EFBD')
    expect(editor.state.doc.nodes[sticky.id].bindings?.['fills.0.color']).toBeUndefined()
    expect(editor.state.doc.nodes[sticky.id].bindings?.opacity).toBe('var-op')

    // 2. Read-only disables sticky swatches and spec Edit while preserving spec Export Markdown.
    editor.setMutationRestriction('Viewer read-only')
    await act(async () => { root!.render(<BoardPanel editor={editor} node={editor.state.doc.nodes[sticky.id]} />) })
    expect([...host!.querySelectorAll<HTMLButtonElement>('.sticky-color-swatch')].every(b => b.disabled)).toBe(true)
    await act(async () => { root!.render(<BoardPanel editor={editor} node={editor.state.doc.nodes[spec.id]} onEditSpecification={() => {}} />) })
    expect(host!.querySelector<HTMLButtonElement>('[data-testid="spec-edit-button"]')!.disabled).toBe(true)
    expect(host!.querySelector<HTMLButtonElement>('[data-testid="spec-export-markdown"]')!.disabled).toBe(false)
    editor.setMutationRestriction(undefined)

    // 3. ConnectorInspector filters out directly hidden, ancestor-hidden, and opposite-endpoint nodes.
    await act(async () => { root!.render(<BoardPanel editor={editor} node={editor.state.doc.nodes[conn.id]} />) })
    const endTrigger = host!.querySelector<HTMLButtonElement>('button[role="combobox"][aria-label="End"]')!
    await act(async () => { endTrigger.click() })
    const endLabels = [...document.querySelectorAll<HTMLButtonElement>('[role="listbox"][aria-label="End"] [role="option"]')]
      .map(el => el.textContent)
    expect(endLabels).toContain('Free point')
    expect(endLabels).toContain('Visible Box B')
    expect(endLabels).not.toContain('Hidden Box')
    expect(endLabels).not.toContain('Hidden Frame')
    expect(endLabels).not.toContain('Child In Hidden Frame')
    expect(endLabels).not.toContain('Visible Box A') // already attached to Start!

    // Read-only disables all ConnectorInspector controls.
    editor.setMutationRestriction('Viewer read-only')
    await act(async () => { root!.render(<BoardPanel editor={editor} node={editor.state.doc.nodes[conn.id]} />) })
    expect(host!.querySelector<HTMLButtonElement>('button[role="combobox"][aria-label="Start"]')!.disabled).toBe(true)
    expect(host!.querySelector<HTMLButtonElement>('button[role="combobox"][aria-label="End"]')!.disabled).toBe(true)
    expect(host!.querySelector<HTMLButtonElement>('[data-testid="connector-style-straight"]')!.disabled).toBe(true)
    expect(host!.querySelector<HTMLButtonElement>('[data-testid="connector-swap-ends"]')!.disabled).toBe(true)
    editor.setMutationRestriction(undefined)

    // 4. External read-only library page disables sticky swatches and prevents mutation.
    editor.switchPage(libPageId)
    await act(async () => { root!.render(<BoardPanel editor={editor} node={editor.state.doc.nodes[libStickyObj.root]} />) })
    const libGreen = host!.querySelector<HTMLButtonElement>('[data-testid="sticky-swatch-b3efbd"]')!
    expect(libGreen.disabled).toBe(true)
    await act(async () => { libGreen.click() })
    expect(editor.state.doc.nodes[libStickyObj.root].fills[0].color).toBe('#fef08a')
  })

  test('readyForDevelopment excludes internal/library/auxiliary pages; setDevStatus and DesignStatusToggle reject protected pages and viewer read-only while keeping Dev Mode exemption', async () => {
    const doc = blank('Dev Status Guards')
    doc.schemaVersion = 37
    const mainScreen = node('frame', 0, 0, 320, 200); mainScreen.name = 'Main Screen'; mainScreen.devStatus = 'ready'
    const mainScreen2 = node('frame', 360, 0, 320, 200); mainScreen2.name = 'Main Screen 2'
    doc.pages[0].children = [mainScreen.id, mainScreen2.id]

    const internalPageId = crypto.randomUUID()
    const internalFrame = node('frame', 0, 0, 200, 200); internalFrame.name = 'Internal Hidden Frame'; internalFrame.devStatus = 'ready'
    doc.pages.push({ id: internalPageId, name: 'Internal Only Canvas', children: [internalFrame.id], background: '#ffffff' })

    const libPageId = addExternalLibraryPage(doc, 'External Kit')
    const libScreen = node('frame', 0, 0, 200, 200); libScreen.name = 'External Kit Screen'; libScreen.devStatus = 'ready'
    const libEditableCandidate = node('frame', 240, 0, 200, 200); libEditableCandidate.name = 'External Kit Unmarked'
    doc.pages.find(p => p.id === libPageId)!.children = [libScreen.id, libEditableCandidate.id]

    const auxPageId = crypto.randomUUID()
    const auxFrame = node('frame', 0, 0, 200, 200); auxFrame.name = 'Sketch Aux Frame'; auxFrame.devStatus = 'ready'
    doc.pages.push({ id: auxPageId, name: 'Symbols', children: [auxFrame.id], background: '#ffffff' })
    doc.designSystem!.sketchContainers = {
      figDocument: { source: 'figma', internalPages: [internalPageId] },
      sketchAuxiliaryPages: { [auxPageId]: { role: 'symbols' } },
    }

    for (const n of [mainScreen, mainScreen2, internalFrame, libScreen, libEditableCandidate, auxFrame]) doc.nodes[n.id] = n
    const editor = makeEditor(doc)

    // 1. readyForDevelopment returns ONLY normal user-page handoff frames.
    expect(readyForDevelopment(editor.state.doc).map(n => n.name)).toEqual(['Main Screen'])

    // 2. setDevStatus rejects external library, internal, and auxiliary page nodes.
    expect(setDevStatus(editor, [libEditableCandidate.id], 'ready').status).toBe('rejected')
    expect(editor.state.doc.nodes[libEditableCandidate.id].devStatus).toBeUndefined()
    expect(setDevStatus(editor, [internalFrame.id], null).status).toBe('rejected')
    expect(editor.state.doc.nodes[internalFrame.id].devStatus).toBe('ready')
    expect(setDevStatus(editor, [auxFrame.id], null).status).toBe('rejected')
    expect(editor.state.doc.nodes[auxFrame.id].devStatus).toBe('ready')

    // 3. DesignStatusToggle disables in viewer read-only, stays enabled in pure Figma Dev Mode, and disables if file-readonly stacks on Dev Mode.
    await act(async () => { root!.render(<DesignStatusToggle editor={editor} nodes={[editor.state.doc.nodes[mainScreen2.id]]} />) })
    expect(host!.querySelector<HTMLInputElement>('[data-testid="design-status-toggle"]')!.disabled).toBe(false)

    editor.setMutationRestriction('Viewer read-only')
    await act(async () => { root!.render(<DesignStatusToggle editor={editor} nodes={[editor.state.doc.nodes[mainScreen2.id]]} />) })
    expect(host!.querySelector<HTMLInputElement>('[data-testid="design-status-toggle"]')!.disabled).toBe(true)
    expect(setDevStatus(editor, [mainScreen2.id], 'ready').status).toBe('rejected')
    editor.setMutationRestriction(undefined)

    await act(async () => {
      setFigmaDevMode(true)
      editor.setMutationRestriction('开发模式只能查看，不能修改文档', 'figma-dev')
      root!.render(<DesignStatusToggle editor={editor} nodes={[editor.state.doc.nodes[mainScreen2.id]]} />)
    })
    expect(host!.querySelector<HTMLInputElement>('[data-testid="design-status-toggle"]')!.disabled).toBe(false)
    expect(setDevStatus(editor, [mainScreen2.id], 'ready').status).toBe('committed')

    await act(async () => {
      editor.setMutationRestriction('此文件为只读或已锁定，不能修改。', 'file-readonly')
      root!.render(<DesignStatusToggle editor={editor} nodes={[editor.state.doc.nodes[mainScreen2.id]]} />)
    })
    expect(host!.querySelector<HTMLInputElement>('[data-testid="design-status-toggle"]')!.disabled).toBe(true)
    await act(async () => {
      editor.setMutationRestriction(undefined, 'file-readonly')
      editor.setMutationRestriction(undefined, 'figma-dev')
      setFigmaDevMode(false)
    })

    // 4. External read-only library page disables DesignStatusToggle even when document is otherwise writable.
    editor.switchPage(libPageId)
    await act(async () => { root!.render(<DesignStatusToggle editor={editor} nodes={[editor.state.doc.nodes[libEditableCandidate.id]]} />) })
    expect(host!.querySelector<HTMLInputElement>('[data-testid="design-status-toggle"]')!.disabled).toBe(true)
  })

  test('CodeLayerSection/CodeLayerPanel block external library pages and commitDraft preserves dirty state when updateProperties rejects', async () => {
    vi.spyOn(codeLayerSandbox, 'runCodeLayer').mockResolvedValue({
      ok: true,
      commands: [{ op: 'clear', color: '#101820' }],
      width: 200,
      height: 120,
      elapsedMs: 1,
    })

    const doc = blank('Code Layer Guards')
    doc.schemaVersion = 44
    const frame = node('frame', 0, 0, 200, 120)
    frame.codeLayer = { language: 'javascript', source: DEFAULT_CODE_LAYER_SOURCE, entry: 'render' }
    const libPageId = addExternalLibraryPage(doc)
    const libFrame = node('frame', 0, 0, 200, 120)
    const libCodeFrame = node('frame', 240, 0, 200, 120)
    libCodeFrame.codeLayer = { language: 'javascript', source: DEFAULT_CODE_LAYER_SOURCE, entry: 'render' }
    doc.pages.find(p => p.id === libPageId)!.children = [libFrame.id, libCodeFrame.id]
    doc.nodes = { [frame.id]: frame, [libFrame.id]: libFrame, [libCodeFrame.id]: libCodeFrame }
    doc.pages[0].children = [frame.id]
    const editor = makeEditor(doc)

    // 1. External read-only library page: CodeLayerSection disables Add and refuses mutation; CodeLayerPanel disables Remove & textarea.
    editor.switchPage(libPageId)
    await act(async () => { root!.render(<CodeLayerSection editor={editor} node={editor.state.doc.nodes[libFrame.id]} />) })
    const addBtn = host!.querySelector<HTMLButtonElement>('[data-testid="code-layer-add"] button')!
    expect(addBtn.disabled).toBe(true)
    await act(async () => { addBtn.click() })
    expect(editor.state.doc.nodes[libFrame.id].codeLayer).toBeUndefined()

    await act(async () => { root!.render(<CodeLayerPanel editor={editor} node={editor.state.doc.nodes[libCodeFrame.id]} />) })
    expect(host!.querySelector<HTMLButtonElement>('button[aria-label="移除代码图层"]')!.disabled).toBe(true)
    expect(host!.querySelector<HTMLTextAreaElement>('textarea[aria-label="代码图层源码"]')!.disabled).toBe(true)

    // 2. Mid-edit rejection on blur MUST preserve hasPendingEdits(editor) === true and keep draft in textarea without silently dropping dirty state.
    editor.switchPage(doc.pages[0].id)
    await act(async () => {
      root!.render(
        <PendingEditContext.Provider value={editor}>
          <CodeLayerPanel editor={editor} node={editor.state.doc.nodes[frame.id]} />
        </PendingEditContext.Provider>,
      )
    })
    const textarea = host!.querySelector<HTMLTextAreaElement>('textarea[aria-label="代码图层源码"]')!
    const editedSource = 'function render(ctx) { ctx.clear("#ff0000"); }'
    await act(async () => { setInputValue(textarea, editedSource) })
    expect(hasPendingEdits(editor)).toBe(true)

    // Restriction arrives before blur so updateProperties returns { status: 'rejected' }.
    editor.setMutationRestriction('Viewer read-only')
    await act(async () => {
      textarea.focus()
      textarea.blur()
    })
    expect(editor.state.doc.nodes[frame.id].codeLayer?.source).toBe(DEFAULT_CODE_LAYER_SOURCE)
    expect(textarea.value).toBe(editedSource)
    expect(hasPendingEdits(editor)).toBe(true)

    // Once read-only clears and component re-renders, blur commits cleanly and clears pending dirty state.
    editor.setMutationRestriction(undefined)
    await act(async () => {
      root!.render(
        <PendingEditContext.Provider value={editor}>
          <CodeLayerPanel editor={editor} node={editor.state.doc.nodes[frame.id]} />
        </PendingEditContext.Provider>,
      )
    })
    await act(async () => {
      textarea.focus()
      textarea.blur()
    })
    expect(editor.state.doc.nodes[frame.id].codeLayer?.source).toBe(editedSource)
    expect(hasPendingEdits(editor)).toBe(false)
  })
})
