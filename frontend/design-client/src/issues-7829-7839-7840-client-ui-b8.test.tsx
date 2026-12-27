import { act } from 'react'
import type { Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { installDom } from './test-dom'
import { Editor } from './engine'
import { blank, node, paint } from './model'
import { emptySystem } from './design-system'
import { interfacePreference } from './interface-preference'
import { AssetsPanel } from './AssetsPanel'
import { VariablesPanel } from './VariablesPanel'
import { SketchStyleSections } from './SketchStyleSections'
import { DevComponentSources } from './dev-sources'
import { SketchSelect } from './SketchSelect'
import { SketchPinControls } from './SketchPinControls'
import { SketchPrototypePopup } from './SketchPrototypePopup'
import { CommandSearch } from './CommandSearch'
import { closeCommandSearch, requestCommandSearch } from './command-search-session'
import { componentDragSnapshot, endComponentDrag } from './component-drag'
import { takeComponentPlacement, cancelComponentPlacement } from './component-placement'
import { registerPendingEdit } from './pending-edits'

let dom: ReturnType<typeof installDom>
let root: Root
let host: HTMLDivElement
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
  const Ctor = (window as unknown as { PointerEvent?: typeof MouseEvent }).PointerEvent ?? window.MouseEvent
  const event = new Ctor(type, { bubbles: true, cancelable: true, ...init })
  if (!('isPrimary' in event) || (init.isPrimary !== undefined && (event as { isPrimary?: boolean }).isPrimary !== init.isPrimary)) {
    Object.defineProperty(event, 'isPrimary', { configurable: true, value: init.isPrimary ?? true })
  }
  if (!('pointerId' in event) || (init.pointerId !== undefined && (event as { pointerId?: number }).pointerId !== init.pointerId)) {
    Object.defineProperty(event, 'pointerId', { configurable: true, value: init.pointerId ?? 1 })
  }
  return event
}

function makeKeyEvent(
  type: string,
  key: string,
  init: KeyboardEventInit & { keyCode?: number } = {},
) {
  const event = new window.KeyboardEvent(type, { key, bubbles: true, cancelable: true, ...init })
  if (init.keyCode !== undefined) {
    Object.defineProperty(event, 'keyCode', { configurable: true, value: init.keyCode })
  }
  if (init.isComposing !== undefined) {
    Object.defineProperty(event, 'isComposing', { configurable: true, value: init.isComposing })
  }
  return event
}

function setInputValue(input: HTMLInputElement | HTMLTextAreaElement, value: string) {
  return act(async () => {
    input.focus()
    const proto = input instanceof window.HTMLTextAreaElement
      ? window.HTMLTextAreaElement.prototype
      : window.HTMLInputElement.prototype
    const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set
    setter?.call(input, value)
    input.dispatchEvent(new window.Event('input', { bubbles: true }))
    input.dispatchEvent(new window.Event('change', { bubbles: true }))
  })
}

beforeEach(async () => {
  dom = installDom([
    'window', 'document', 'navigator', 'HTMLElement', 'SVGElement', 'HTMLButtonElement', 'HTMLInputElement',
    'HTMLSelectElement', 'HTMLTextAreaElement', 'Node', 'Element', 'Event', 'CustomEvent', 'KeyboardEvent',
    'MouseEvent', 'FocusEvent', 'localStorage', 'FileReader', 'Document', 'getComputedStyle',
  ])
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  Object.defineProperty(dom.window.HTMLElement.prototype, 'scrollIntoView', { configurable: true, value: () => {} })
  localStorage.clear()
  interfacePreference.reset()
  interfacePreference.set({ locale: 'zh-CN', uiMode: 'figma' })
  closeCommandSearch()
  endComponentDrag()
  editors = []
  host = document.createElement('div')
  host.id = 'root'
  document.body.append(host)
  root = (await import('react-dom/client')).createRoot(host)
})

afterEach(async () => {
  await act(async () => { root.unmount() })
  closeCommandSearch()
  endComponentDrag()
  for (const ed of editors) {
    cancelComponentPlacement(ed)
    ed.dispose()
  }
  interfacePreference.reset()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  dom.window.close()
})

describe('#7829 AssetsPanel, VariablesPanel, and SketchStyleSections regressions', () => {
  test('AssetsPanel component set card exposes aria-haspopup="menu", opens context menu on Shift+F10, and place() rechecks busy/interactionActive', async () => {
    const doc = blank('Assets')
    const setNode = node('frame', 0, 0, 200, 100)
    setNode.name = 'ButtonSet'
    setNode.componentSet = true
    const v1 = node('frame', 10, 10, 80, 40)
    v1.name = 'State=Default'
    v1.component = { description: '', variants: { State: 'Default' }, properties: {} }
    setNode.children = [v1.id]
    doc.nodes[setNode.id] = setNode
    doc.nodes[v1.id] = v1
    doc.pages[0].children = [setNode.id]
    const ed = makeEditor(doc)

    await act(async () => { root.render(<AssetsPanel editor={ed} />) })

    const setCard = document.querySelector<HTMLButtonElement>('[data-testid="component-set-group"] button.component-asset')!
    expect(setCard.getAttribute('aria-haspopup')).toBe('menu')

    await act(async () => {
      setCard.dispatchEvent(makeKeyEvent('keydown', 'F10', { shiftKey: true }))
    })
    expect(document.querySelector('.asset-context-menu')).not.toBeNull()

    // Dismiss via Escape
    const menuEl = document.querySelector<HTMLElement>('.asset-context-menu')!
    await act(async () => { menuEl.dispatchEvent(makeKeyEvent('keydown', 'Escape')) })
    expect(document.querySelector('.asset-context-menu')).toBeNull()

    // Open context menu with (0,0) coords and verify insert-instance aborts if interactionActive flips before async completion
    await act(async () => {
      setCard.dispatchEvent(new window.MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 0, clientY: 0 }))
    })
    const insertItem = document.querySelector<HTMLButtonElement>('[data-menu-command="insert-instance"]')!
    expect(insertItem.disabled).toBe(false)
    await act(async () => {
      ed.begin('drag during place')
      insertItem.click()
      await Promise.resolve()
    })
    ed.cancel()
    expect(takeComponentPlacement(ed)).toBeUndefined()
  })

  test('VariablesPanel keeps sibling groups in sidebar, enables extended inherited color swatch, contains Escape in description, disables single-mode delete, disables bindings on locked layer, and guards IME 229', async () => {
    const doc = blank('Vars')
    doc.schemaVersion = 42
    const rect = node('rectangle', 0, 0, 100, 100)
    rect.locked = true
    doc.nodes[rect.id] = rect
    doc.pages[0].children = [rect.id]
    doc.designSystem = {
      ...emptySystem(),
      collections: {
        base: { name: 'Base', modes: ['Light'], defaultMode: 'Light' },
        brand: { name: 'Brand', modes: ['Light'], defaultMode: 'Light', extendsCollectionId: 'base' },
      },
      variables: {
        v1: { name: 'Colors/Primary', collection: 'base', kind: 'color', values: { Light: '#112233' } },
        v2: { name: 'Spacing/Small', collection: 'base', kind: 'number', values: { Light: 8 } },
      },
      activeModes: { base: 'Light', brand: 'Light' },
    }
    const ed = makeEditor(doc)
    ed.select([rect.id])

    await act(async () => { root.render(<VariablesPanel editor={ed} />) })

    // 1. Clicking 'Colors' in group sidebar must keep sibling group 'Spacing' visible
    const sidebar = () => document.querySelector<HTMLElement>('[data-testid="variables-group-sidebar"]')!
    const colorsBtn = [...sidebar().querySelectorAll('button')].find(b => b.textContent?.includes('Colors'))!
    await act(async () => { colorsBtn.click() })
    const groupTexts = [...sidebar().querySelectorAll('button')].map(b => b.textContent || '')
    expect(groupTexts.some(t => t.includes('Colors'))).toBe(true)
    expect(groupTexts.some(t => t.includes('Spacing'))).toBe(true)
    // Reset to All
    await act(async () => { sidebar().querySelector('button')!.click() })

    // 2. Single-mode header delete button must be disabled
    const deleteModeBtn = document.querySelector<HTMLButtonElement>('th button[aria-label*="删除模式"]')!
    expect(deleteModeBtn.disabled).toBe(true)

    // 3. Binding controls comboboxes must be disabled on locked layer (matching local modes)
    const localModeBoxes = [...document.querySelectorAll<HTMLButtonElement>('.variables-local-modes button[role="combobox"]')]
    expect(localModeBoxes.every(b => b.disabled)).toBe(true)
    const bindingBoxes = [...document.querySelectorAll<HTMLButtonElement>('.variables-binding-controls button[role="combobox"]')]
    expect(bindingBoxes.length).toBeGreaterThan(0)
    expect(bindingBoxes.every(b => b.disabled)).toBe(true)

    // 4. VariableDescription Escape reverts draft without closing .variables-details
    const detailsBtn = document.querySelector<HTMLButtonElement>('button[aria-label*="详情"]')!
    await act(async () => { detailsBtn.click() })
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)) })
    expect(document.querySelector('.variables-details')).not.toBeNull()
    const desc = document.querySelector<HTMLTextAreaElement>('textarea[aria-label="变量描述"]')!
    await setInputValue(desc, 'unsaved draft')
    await act(async () => { desc.dispatchEvent(makeKeyEvent('keydown', 'Escape')) })
    expect(document.querySelector('.variables-details')).not.toBeNull()
    expect(desc.value).toBe('')
    await act(async () => {
      document.querySelector<HTMLButtonElement>('.variables-details button')!.click()
    })

    // 5. Extended collection Brand: inherited color swatch must be enabled (disabled === false)
    const brandBtn = [...document.querySelectorAll<HTMLButtonElement>('.variables-collections button')]
      .find(b => b.textContent?.includes('Brand'))!
    await act(async () => { brandBtn.click() })
    const swatch = document.querySelector<HTMLButtonElement>('[data-testid="variable-color-swatch-v1-Light"]')!
    expect(swatch.disabled).toBe(false)

    // 6. Switch back to Base, select a row, dispatch IME keyCode=229 Backspace -> must NOT open removal alertdialog;
    //    context menu IME Escape must NOT close context menu; Backspace while external dialog is open must NOT open removal
    const baseBtn = [...document.querySelectorAll<HTMLButtonElement>('.variables-collections button')]
      .find(b => b.textContent?.includes('Base'))!
    await act(async () => { baseBtn.click() })
    const rowPicker = document.querySelector<HTMLButtonElement>('.variables-row-picker')!
    await act(async () => { rowPicker.click() })
    const panel = document.querySelector<HTMLDivElement>('.variables-panel')!
    await act(async () => { panel.dispatchEvent(makeKeyEvent('keydown', 'Backspace', { isComposing: true, keyCode: 229 })) })
    expect(document.querySelector('.variables-removal')).toBeNull()

    const varRow = document.querySelector<HTMLTableRowElement>('tr[data-variable-id="v1"]')!
    await act(async () => { varRow.dispatchEvent(new window.MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 50, clientY: 50 })) })
    expect(document.querySelector('[data-testid="variables-row-context-menu"]')).not.toBeNull()
    await act(async () => { window.dispatchEvent(makeKeyEvent('keydown', 'Escape', { isComposing: true, keyCode: 229 })) })
    expect(document.querySelector('[data-testid="variables-row-context-menu"]')).not.toBeNull()
    await act(async () => { window.dispatchEvent(makeKeyEvent('keydown', 'Escape')) })
    expect(document.querySelector('[data-testid="variables-row-context-menu"]')).toBeNull()

    const fakeDialog = document.createElement('div')
    fakeDialog.setAttribute('role', 'dialog')
    document.body.append(fakeDialog)
    try {
      await act(async () => { panel.dispatchEvent(makeKeyEvent('keydown', 'Backspace')) })
      expect(document.querySelector('.variables-removal')).toBeNull()
    } finally {
      fakeDialog.remove()
    }
  })

  test('SketchStyleSections does not call setGlassToOpen / setBlurToOpen when addBlurKind is rejected by readOnly or locked layer', async () => {
    const doc = blank('Sketch Blur')
    const rect = node('rectangle', 0, 0, 100, 100)
    rect.locked = true
    doc.nodes[rect.id] = rect
    doc.pages[0].children = [rect.id]
    const ed = makeEditor(doc)
    ed.select([rect.id])
    ed.setMutationRestriction('Read-only', 'file-readonly')

    const setGlassToOpen = vi.fn()
    const setBlurToOpen = vi.fn()
    const update = (fn: (n: typeof rect, d: typeof doc) => void, label?: string) => {
      ed.updateProperties([rect.id], fn, label)
    }

    await act(async () => {
      root.render(
        <SketchStyleSections
          editor={ed}
          node={ed.state.doc.nodes[rect.id]}
          doc={ed.state.doc}
          update={update}
          removeStacks={false}
          units={{ parentX: 1, parentY: 1, width: 1, height: 1, x: 1, y: 1, style: 1 }}
          backdropFillNotice={() => null}
          glassToOpen={null}
          setGlassToOpen={setGlassToOpen}
          blurToOpen={null}
          setBlurToOpen={setBlurToOpen}
        />,
      )
    })

    const addEffectBtn = document.querySelector<HTMLButtonElement>('[data-property-section="blur"] button[aria-label="添加效果"]')!
    await act(async () => { addEffectBtn.click() })
    const glassOption = document.querySelector<HTMLButtonElement>('[role="listbox"][aria-label="添加效果"] [data-value="glass"]')!
    await act(async () => { glassOption.click() })
    expect(ed.state.doc.nodes[rect.id].effects).toHaveLength(0)
    expect(setGlassToOpen).not.toHaveBeenCalled()
    expect(setBlurToOpen).not.toHaveBeenCalled()

    // Negative control: unlocked & writable adds glass and invokes setGlassToOpen
    ed.setMutationRestriction(undefined, 'file-readonly')
    ed.change('unlock', draft => { draft.nodes[rect.id].locked = false })
    await act(async () => {
      root.render(
        <SketchStyleSections
          editor={ed}
          node={ed.state.doc.nodes[rect.id]}
          doc={ed.state.doc}
          update={update}
          removeStacks={false}
          units={{ parentX: 1, parentY: 1, width: 1, height: 1, x: 1, y: 1, style: 1 }}
          backdropFillNotice={() => null}
          glassToOpen={null}
          setGlassToOpen={setGlassToOpen}
          blurToOpen={null}
          setBlurToOpen={setBlurToOpen}
        />,
      )
    })
    await act(async () => {
      document.querySelector<HTMLButtonElement>('[data-property-section="blur"] button[aria-label="添加效果"]')!.click()
    })
    await act(async () => {
      document.querySelector<HTMLButtonElement>('[role="listbox"][aria-label="添加效果"] [data-value="glass"]')!.click()
    })
    expect(ed.state.doc.nodes[rect.id].effects).toHaveLength(1)
    expect(setGlassToOpen).toHaveBeenCalledWith(ed.state.doc.nodes[rect.id].effects[0].id)
  })
})

describe('#7839 dev-sources, SketchSelect, SketchPinControls, and SketchPrototypePopup regressions', () => {
  test('DevComponentSources survives missing library.nodeMap, reports external library for master component, and guards dev-go-to-main', async () => {
    const doc = blank('Dev Sources')
    doc.schemaVersion = 4
    const kitPage = { id: 'kit-page', name: 'Design Kit', children: [] as string[], background: '#eeeff3' }
    const master = node('frame', 0, 0, 120, 40)
    master.name = 'PrimaryButton'
    master.component = { description: '', variants: {}, properties: {} }
    doc.nodes[master.id] = master
    kitPage.children = [master.id]
    doc.pages.push(kitPage)

    const inst = node('frame', 20, 20, 120, 40)
    inst.name = 'PrimaryButton Instance'
    inst.instance = { componentId: master.id, overrides: {}, propertyValues: {} }
    doc.nodes[inst.id] = inst
    doc.pages[0].children = [inst.id]

    // Intentionally omit nodeMap to reproduce the TypeError crash
    doc.designSystem = {
      ...emptySystem(),
      libraries: {
        kit: {
          name: 'Design Kit',
          version: 1,
          digest: 'digest-1',
          componentIds: [master.id],
          nodeMap: undefined as unknown as Record<string, string>,
          pageId: kitPage.id,
        },
      },
    }
    const ed = makeEditor(doc)
    ed.select([master.id])

    // 1. Selecting master component with missing nodeMap must NOT throw and must show "Design Kit"
    await act(async () => {
      root.render(
        <DevComponentSources
          editor={ed}
          document={ed.state.doc}
          node={master}
          parents={ed.parentMap(ed.state.doc)}
          en={false}
          onCopy={async () => {}}
        />,
      )
    })
    const sourceSection = document.querySelector<HTMLElement>('[data-testid="dev-component-source"]')!
    expect(sourceSection.textContent).toContain('Design Kit')
    expect(sourceSection.textContent).not.toContain('当前文档')

    // 2. dev-go-to-main respects interactionActive and commitPendingEdits
    const goToMainSpy = vi.spyOn(ed, 'goToMain')
    const commitSpy = vi.fn(() => false)
    const unregister = registerPendingEdit(ed, { dirty: () => true, commit: commitSpy })
    try {
      await act(async () => {
        root.render(
          <DevComponentSources
            editor={ed}
            document={ed.state.doc}
            node={inst}
            parents={ed.parentMap(ed.state.doc)}
            en={false}
            onCopy={async () => {}}
          />,
        )
      })
      const goBtn = document.querySelector<HTMLButtonElement>('[data-testid="dev-go-to-main"]')!
      await act(async () => { goBtn.click() })
      expect(commitSpy).toHaveBeenCalledTimes(1)
      expect(goToMainSpy).not.toHaveBeenCalled()

      await act(async () => { ed.begin('busy drag') })
      await act(async () => { goBtn.click() })
      expect(goToMainSpy).not.toHaveBeenCalled()
      await act(async () => {
        root.render(
          <DevComponentSources
            editor={ed}
            document={ed.state.doc}
            node={inst}
            parents={ed.parentMap(ed.state.doc)}
            en={false}
            onCopy={async () => {}}
          />,
        )
      })
      expect(document.querySelector<HTMLButtonElement>('[data-testid="dev-go-to-main"]')!.disabled).toBe(true)
      await act(async () => { ed.cancel() })
    } finally {
      unregister()
    }
  })

  test('SketchSelect forwards id to rendered combobox button for label htmlFor association', async () => {
    await act(async () => {
      root.render(
        <>
          <label htmlFor="sketch-viewport-id">Viewport</label>
          <SketchSelect id="sketch-viewport-id" value="auto" onChange={() => {}}>
            <option value="auto">Auto</option>
            <option value="custom">Custom</option>
          </SketchSelect>
        </>,
      )
    })
    const combobox = document.getElementById('sketch-viewport-id')
    expect(combobox).not.toBeNull()
    expect(combobox?.getAttribute('role')).toBe('combobox')
  })

  test('SketchPinControls invalidates context menu on selection change and commits pending edits before mutating pins', async () => {
    const doc = blank('Pins')
    const frame = node('frame', 0, 0, 300, 300)
    const childA = node('rectangle', 10, 10, 50, 50)
    const childB = node('rectangle', 100, 10, 50, 50)
    frame.children = [childA.id, childB.id]
    doc.nodes[frame.id] = frame
    doc.nodes[childA.id] = childA
    doc.nodes[childB.id] = childB
    doc.pages[0].children = [frame.id]
    const ed = makeEditor(doc)
    ed.select([childA.id])

    await act(async () => {
      root.render(<SketchPinControls editor={ed} node={ed.state.doc.nodes[childA.id]} disabled={false} />)
    })

    const box = document.querySelector<HTMLDivElement>('.sketch-constraint-box')!
    await act(async () => {
      box.dispatchEvent(new window.MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 50, clientY: 50 }))
    })
    expect(document.querySelector('[role="menu"]')).not.toBeNull()

    // Switching selection to childB without changing document version must dismiss the stale menu
    await act(async () => { ed.select([childB.id]) })
    expect(document.querySelector('[role="menu"]')).toBeNull()

    // Pending edit refusing commit blocks pin mutation
    await act(async () => { ed.select([childA.id]) })
    const commitSpy = vi.fn(() => false)
    const unregister = registerPendingEdit(ed, { dirty: () => true, commit: commitSpy })
    try {
      const beforeConstraints = ed.state.doc.nodes[childA.id].constraints
      const topBtn = document.querySelector<HTMLButtonElement>('.edge-top')!
      await act(async () => { topBtn.click() })
      expect(commitSpy).toHaveBeenCalledTimes(1)
      expect(ed.state.doc.nodes[childA.id].constraints).toEqual(beforeConstraints)
    } finally {
      unregister()
    }
  })

  test('SketchPrototypePopup subscribes to editor state, closes on Escape, and commits pending edits before preview', async () => {
    const doc = blank('Sketch Proto')
    const f1 = node('frame', 0, 0, 200, 200)
    f1.name = 'Artboard A'
    doc.nodes[f1.id] = f1
    doc.pages[0].children = [f1.id]
    const ed = makeEditor(doc)
    const close = vi.fn()
    const preview = vi.fn()

    await act(async () => {
      root.render(<SketchPrototypePopup editor={ed} armed={false} english preview={preview} close={close} />)
    })

    // Preview commits pending edits first
    const commitSpy = vi.fn(() => false)
    const unregister = registerPendingEdit(ed, { dirty: () => true, commit: commitSpy })
    try {
      const previewBtn = document.querySelector<HTMLButtonElement>('button[aria-label="Preview Prototype"]')!
      await act(async () => { previewBtn.click() })
      expect(commitSpy).toHaveBeenCalledTimes(1)
      expect(preview).not.toHaveBeenCalled()
    } finally {
      unregister()
    }

    // IME Escape ignored, plain Escape calls close
    await act(async () => { window.dispatchEvent(makeKeyEvent('keydown', 'Escape', { isComposing: true, keyCode: 229 })) })
    expect(close).not.toHaveBeenCalled()

    await act(async () => { window.dispatchEvent(makeKeyEvent('keydown', 'Escape')) })
    expect(close).toHaveBeenCalledTimes(1)
  })
})

describe('#7840 CommandSearch regressions', () => {
  test('CommandSearch reacts to live file-readonly, leaves Home/End unhijacked in input, closes filter menu on blur (not IME Esc), stops backdrop pointerdown propagation, and cleans component drag on unmount', async () => {
    const doc = blank('Cmd Search')
    const comp = node('frame', 0, 0, 100, 50)
    comp.name = 'CardComp'
    comp.component = { description: '', variants: {}, properties: {} }
    doc.nodes[comp.id] = comp
    doc.pages[0].children = [comp.id]
    const ed = makeEditor(doc)
    // Make an undoable change so Undo is initially enabled
    ed.change('rename', draft => { draft.nodes[comp.id].name = 'CardComp v2' })
    expect(ed.canUndo).toBe(true)

    await act(async () => { root.render(<CommandSearch editor={ed} />) })
    await act(async () => { requestCommandSearch(null, 'commands') })

    const input = document.querySelector<HTMLInputElement>('.command-search-dialog input[role="combobox"]')!
    expect(input).not.toBeNull()

    // 1. Live readOnly subscription updates undo command to aria-disabled="true"
    await setInputValue(input, '撤销')
    const undoRowBefore = [...document.querySelectorAll<HTMLButtonElement>('.command-search-option')]
      .find(btn => btn.textContent?.includes('撤销'))!
    expect(undoRowBefore.getAttribute('aria-disabled')).toBeNull()

    await act(async () => { ed.setMutationRestriction('Read-only', 'file-readonly') })
    const undoRowAfter = [...document.querySelectorAll<HTMLButtonElement>('.command-search-option')]
      .find(btn => btn.textContent?.includes('撤销'))!
    expect(undoRowAfter.getAttribute('aria-disabled')).toBe('true')
    await act(async () => { ed.setMutationRestriction(undefined, 'file-readonly') })

    // 2. Home / End (and Shift+Home) inside search input must NOT be defaultPrevented
    input.focus()
    const homeEv = makeKeyEvent('keydown', 'Home')
    const endEv = makeKeyEvent('keydown', 'End')
    const shiftHomeEv = makeKeyEvent('keydown', 'Home', { shiftKey: true })
    await act(async () => {
      input.dispatchEvent(homeEv)
      input.dispatchEvent(endEv)
      input.dispatchEvent(shiftHomeEv)
    })
    expect(homeEv.defaultPrevented).toBe(false)
    expect(endEv.defaultPrevented).toBe(false)
    expect(shiftHomeEv.defaultPrevented).toBe(false)

    // 3. Group filter menu: IME keyCode=229 Escape must NOT close; window.blur MUST close
    const filterTrigger = document.querySelector<HTMLButtonElement>('.command-search-filter')!
    await act(async () => { filterTrigger.click() })
    const filterMenu = document.querySelector<HTMLDivElement>('.command-search-filter-menu')!
    expect(filterMenu).not.toBeNull()

    await act(async () => {
      filterMenu.dispatchEvent(makeKeyEvent('keydown', 'Escape', { isComposing: true, keyCode: 229 }))
    })
    expect(document.querySelector('.command-search-filter-menu')).not.toBeNull()

    await act(async () => { window.dispatchEvent(new window.Event('blur')) })
    expect(document.querySelector('.command-search-filter-menu')).toBeNull()

    // 4. Backdrop pointerdown stops propagation to document.body and ignores right-click
    let bodySawDown = false
    const onBodyDown = () => { bodySawDown = true }
    document.body.addEventListener('pointerdown', onBodyDown)
    try {
      const backdrop = document.querySelector<HTMLDivElement>('.command-search-backdrop')!
      await act(async () => { backdrop.dispatchEvent(makePointerEvent('pointerdown', { button: 2, isPrimary: true })) })
      expect(bodySawDown).toBe(false)
      expect(document.querySelector('.command-search-dialog')).not.toBeNull()

      await act(async () => { backdrop.dispatchEvent(makePointerEvent('pointerdown', { button: 0, isPrimary: true })) })
      expect(bodySawDown).toBe(false)
      expect(document.querySelector('.command-search-dialog')).toBeNull()
    } finally {
      document.body.removeEventListener('pointerdown', onBodyDown)
    }

    // 5. Component drag unmount cleanup: Escape mid-drag clears componentDragSnapshot()
    await act(async () => { requestCommandSearch(null, 'components') })
    const compOption = document.querySelector<HTMLButtonElement>('.command-search-option[draggable="true"]')!
    expect(compOption).not.toBeNull()
    const dragEvent = new window.Event('dragstart', { bubbles: true, cancelable: true })
    Object.defineProperty(dragEvent, 'dataTransfer', {
      configurable: true,
      value: { setData: vi.fn(), effectAllowed: '' },
    })
    await act(async () => { compOption.dispatchEvent(dragEvent) })
    expect(componentDragSnapshot()).not.toBeNull()

    await act(async () => { window.dispatchEvent(makeKeyEvent('keydown', 'Escape')) })
    expect(document.querySelector('.command-search-dialog')).toBeNull()
    expect(componentDragSnapshot()).toBeNull()
  })
})
