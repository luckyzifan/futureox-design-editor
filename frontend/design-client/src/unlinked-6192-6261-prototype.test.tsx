// @vitest-environment jsdom
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { installCanvasGestureDom } from './canvas-gesture-test-dom'
import { Editor } from './engine'
import { blank, node, validateDocument, type DesignDocument } from './model'
import { emptySystem } from './design-system'
import { interfacePreference } from './interface-preference'
import { shortcutPreference } from './shortcut-preference'
import { applyInterfaceLayout } from './interface-layout'
import { setPrototypeTab } from './prototype-chrome'
import { DesignTools } from './DesignTools'
import { PrototypeLogicBuilder } from './PrototypeLogicBuilder'
import { CanvasPrototypeInteractionPopover } from './CanvasPrototypeInteractionPopover'
import { PrototypeWire } from './PrototypeWire'
import { Canvas } from './Canvas'
import { scene } from './geometry'
import { insertInstance, stampKeys } from './components'
import { effectivePrototypeInteractions, type Interaction } from './prototype'
import { readPrototypeDevicePreset } from './prototype-presentation'

vi.mock('./kernel/Surface', async () => {
  const { useLayoutEffect } = await import('react')
  return {
    KernelSurface(props: import('./kernel/Surface').SurfaceProps) {
      useLayoutEffect(() => {
        props.onPresentation?.({
          ...props, epoch: props.presentationEpoch ?? 0, pixelRatio: 1, managed: false,
        })
      }, [props.document, props.pageId, props.view, props.width, props.height, props.presentationEpoch, props.onPresentation])
      return <div data-testid="surface-boundary" />
    },
  }
})

let dom: ReturnType<typeof installCanvasGestureDom>['dom']
let root: Root
let mount: HTMLDivElement
let editors: Editor[] = []

beforeEach(() => {
  ;({ dom } = installCanvasGestureDom())
  interfacePreference.reset()
  interfacePreference.set({ uiMode: 'figma', locale: 'en' })
  shortcutPreference.set('figma-like')
  applyInterfaceLayout('figma')
  setPrototypeTab('design')
  localStorage.clear()
  mount = document.createElement('div')
  document.body.append(mount)
  root = createRoot(mount)
})

afterEach(async () => {
  await act(async () => root.unmount())
  mount.remove()
  for (const editor of editors) editor.dispose()
  editors = []
  interfacePreference.reset()
  setPrototypeTab('design')
  dom.window.close()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

function editorFor(doc: DesignDocument) {
  const editor = new Editor(doc)
  editors.push(editor)
  return editor
}

async function render(ui: React.ReactElement) {
  await act(async () => { root.render(ui); for (let i = 0; i < 6; i++) await Promise.resolve() })
}

async function chooseOption(trigger: HTMLButtonElement, value: string) {
  await act(async () => { trigger.click() })
  const option = document.querySelector<HTMLButtonElement>(`[role="listbox"] [role="option"][data-value="${value}"]`)
  expect(option, `option ${value}`).not.toBeNull()
  await act(async () => { option!.click() })
}

function variableDoc() {
  const doc = blank('Variables')
  doc.schemaVersion = 39
  doc.designSystem = emptySystem()
  doc.designSystem.collections.theme = { name: 'Theme', modes: ['Light', 'Dark'], defaultMode: 'Light' }
  doc.designSystem.activeModes.theme = 'Light'
  doc.designSystem.variables = {
    counter: { name: 'Counter', collection: 'theme', kind: 'number', values: { Light: 0, Dark: 100 } },
    text: { name: 'CounterText', collection: 'theme', kind: 'string', values: { Light: 'a', Dark: 'b' } },
    other: { name: 'OtherNum', collection: 'theme', kind: 'number', values: { Light: 7, Dark: 8 } },
  }
  const home = node('frame', 0, 0, 200, 200); home.name = 'Home'
  const button = node('rectangle', 20, 20, 80, 40); button.name = 'Trigger'
  const detail = node('frame', 300, 0, 200, 200); detail.name = 'Detail'
  home.children = [button.id]
  doc.nodes = { [home.id]: home, [button.id]: button, [detail.id]: detail }
  doc.pages[0].children = [home.id, detail.id]
  return { doc, home, button, detail }
}

function actionSwitchDoc() {
  const doc = blank('Action switch')
  doc.schemaVersion = 39
  const home = node('frame', 0, 0, 200, 200); home.name = 'Home'
  const button = node('rectangle', 20, 20, 80, 40); button.name = 'OpenFilterBtn'
  const detail = node('frame', 300, 0, 200, 200); detail.name = 'Detail'
  const sheet = node('frame', 600, 0, 200, 200); sheet.name = 'FilterSheet'
  home.children = [button.id]
  doc.nodes = { [home.id]: home, [button.id]: button, [detail.id]: detail, [sheet.id]: sheet }
  doc.pages[0].children = [home.id, detail.id, sheet.id]
  doc.prototype = {
    interactions: {
      [button.id]: [{
        trigger: 'click',
        actions: [{
          kind: 'navigate', target: sheet.id, transitionStyle: 'slide-left', durationMs: 420, easingCurve: 'ease-in-out',
        }],
      }],
    },
  }
  return { doc, home, button, detail, sheet }
}

describe('#6261 Set variable inspector and logic builder', () => {
  test('DesignTools reads targetVariable, keeps the value editor visible and clears variable aliases on retarget', async () => {
    const { doc, button, detail } = variableDoc()
    doc.prototype = {
      interactions: {
        [button.id]: [{
          trigger: 'click',
          actions: [
            { kind: 'set-variable', targetVariable: 'other', value: 42 },
            { kind: 'set-variable', targetVariableSetId: 'theme', targetVariableModeId: 'Dark' },
          ],
        }],
      },
    }
    const editor = editorFor(doc)
    editor.select([button.id])
    await render(<DesignTools editor={editor} initialTab="prototype" embedded onClose={() => {}} />)
    const target = mount.querySelector<HTMLButtonElement>('button[role="combobox"][aria-label="Action target"]')!
    expect(target).not.toBeNull()
    expect(target.dataset.value).toBe('other')
    expect(target.querySelector('.app-select-label')?.textContent).toBe('OtherNum')
    const value = mount.querySelector<HTMLInputElement>('input[aria-label="New variable value"]')!
    expect(value).not.toBeNull()
    expect(value.value).toBe('42')
    expect(mount.querySelector<HTMLElement>('[data-testid="prototype-var-mode-collection"]')).not.toBeNull()

    await chooseOption(target, 'counter')
    const action = editor.state.doc.prototype!.interactions[button.id][0].actions[0]
    expect(action).toMatchObject({ kind: 'set-variable', target: 'counter', value: 0 })
    expect(action.targetVariable).toBeUndefined()
    expect(action.targetVariableData).toBeUndefined()
    expect(mount.querySelector<HTMLInputElement>('input[aria-label="New variable value"]')?.value).toBe('0')
    expect(detail.id).not.toBe(button.id)
  })

  test('PrototypeLogicBuilder resolves targetVariable, preserves set-variable-mode and edits mode actions', async () => {
    const { doc, button } = variableDoc()
    const event: Interaction = {
      trigger: 'click',
      actions: [
        { kind: 'set-variable', targetVariable: 'other', value: 42 },
        { kind: 'set-variable', targetVariableSetId: 'theme', targetVariableModeId: 'Dark' },
      ],
    }
    doc.prototype = { interactions: { [button.id]: [event] } }
    const changes: import('./prototype').PrototypeAction[][] = []
    await render(<PrototypeLogicBuilder doc={doc} event={event} onChange={actions => changes.push(actions)} />)

    const kinds = [...mount.querySelectorAll<HTMLButtonElement>('button[role="combobox"][aria-label="Logic action type"]')]
    expect(kinds.map(select => select.dataset.value)).toEqual(['set-variable', 'set-variable-mode'])
    expect(kinds[1].querySelector('.app-select-label')?.textContent).toBe('Set variable mode')
    const variable = mount.querySelector<HTMLButtonElement>('button[role="combobox"][aria-label="Variable to assign"]')!
    expect(variable.dataset.value).toBe('other')
    const literals = [...mount.querySelectorAll<HTMLInputElement>('input[aria-label="Literal value"]')]
    expect(literals).toHaveLength(1)
    expect(literals[0].value).toBe('42')
    const collection = mount.querySelector<HTMLButtonElement>('button[role="combobox"][aria-label="Variable collections"]')!
    const mode = mount.querySelector<HTMLButtonElement>('button[role="combobox"][aria-label="Variable mode"]')!
    expect(collection.dataset.value).toBe('theme')
    expect(mode.dataset.value).toBe('Dark')

    await chooseOption(variable, 'counter')
    await chooseOption(mode, 'Light')
    const apply = [...mount.querySelectorAll<HTMLButtonElement>('button')].find(button => button.textContent === 'Apply logic')!
    await act(async () => { apply.click() })
    expect(mount.querySelector('[role="alert"]')).toBeNull()
    expect(changes).toHaveLength(1)
    expect(changes[0][0]).toMatchObject({ kind: 'set-variable', target: 'counter', expression: { kind: 'literal', value: 0 } })
    expect(changes[0][0].targetVariable).toBeUndefined()
    expect(changes[0][1]).toEqual({ kind: 'set-variable', targetVariableSetId: 'theme', targetVariableModeId: 'Light' })
  })

  test('PrototypeLogicBuilder applies instance override interactions without Interaction owner missing', async () => {
    const doc = blank('Override logic')
    doc.schemaVersion = 39
    doc.designSystem = emptySystem()
    const master = node('frame', 0, 0, 80, 60)
    master.component = { variants: {}, properties: {} }
    const child = node('rectangle', 0, 0, 40, 20)
    master.children = [child.id]
    const target = node('frame', 300, 0, 100, 80)
    doc.nodes = { [master.id]: master, [child.id]: child, [target.id]: target }
    doc.pages[0].children = [master.id, target.id]
    stampKeys(doc, master.id)
    const instanceId = insertInstance(doc, master.id, doc.pages[0].id, { x: 120, y: 0 })
    const editor = editorFor(doc)
    const materialized = editor.authoredDocument
    const inner = Object.values(materialized.nodes).find(node => node.instanceOrigin?.owner === instanceId)!
    const key = inner.instanceOrigin!.key
    const event: Interaction = { trigger: 'click', actions: [{ kind: 'navigate', target: target.id }] }
    materialized.nodes[instanceId].instance!.overrides[key] = { prototypeInteractions: [event] }
    const changes: import('./prototype').PrototypeAction[][] = []
    const first = document.createElement('div'); document.body.append(first)
    const firstRoot = createRoot(first)
    try {
      await act(async () => {
        firstRoot.render(<PrototypeLogicBuilder doc={materialized} event={event} onChange={actions => changes.push(actions)} />)
      })
      const apply = [...first.querySelectorAll<HTMLButtonElement>('button')].find(button => button.textContent === 'Apply logic')!
      await act(async () => { apply.click() })
      expect(first.querySelector('[role="alert"]')).toBeNull()
      expect(changes).toHaveLength(1)
      await act(async () => firstRoot.unmount())
    } finally { first.remove() }

    delete materialized.nodes[instanceId].instance!.overrides[key]
    const second = document.createElement('div'); document.body.append(second)
    const secondRoot = createRoot(second)
    try {
      await act(async () => {
        secondRoot.render(<PrototypeLogicBuilder doc={materialized} event={event} ownerId={inner.id} onChange={actions => changes.push(actions)} />)
      })
      const apply = [...second.querySelectorAll<HTMLButtonElement>('button')].find(button => button.textContent === 'Apply logic')!
      await act(async () => { apply.click() })
      expect(second.querySelector('[role="alert"]')).toBeNull()
      expect(changes).toHaveLength(2)
      await act(async () => secondRoot.unmount())
    } finally { second.remove() }
  })
})

describe('#6192 prototype interaction editing and multi-select', () => {
  test('DesignTools preserves destination and transition settings while switching target actions and excludes the source frame on fallback', async () => {
    const { doc, home, button, detail, sheet } = actionSwitchDoc()
    const editor = editorFor(doc)
    editor.select([button.id])
    await render(<DesignTools editor={editor} initialTab="prototype" embedded onClose={() => {}} />)
    const actionSelect = mount.querySelector<HTMLButtonElement>('button[role="combobox"][aria-label="Interaction action"]')!
    await chooseOption(actionSelect, 'overlay')
    let action = editor.state.doc.prototype!.interactions[button.id][0].actions[0]
    expect(action).toMatchObject({
      kind: 'overlay', target: sheet.id, transitionStyle: 'slide-left', durationMs: 420, easingCurve: 'ease-in-out',
    })
    await chooseOption(actionSelect, 'navigate')
    action = editor.state.doc.prototype!.interactions[button.id][0].actions[0]
    expect(action).toMatchObject({
      kind: 'navigate', target: sheet.id, transitionStyle: 'slide-left', durationMs: 420, easingCurve: 'ease-in-out',
    })
    await chooseOption(actionSelect, 'back')
    await chooseOption(actionSelect, 'navigate')
    action = editor.state.doc.prototype!.interactions[button.id][0].actions[0]
    expect(action.target).toBe(detail.id)
    expect(action.target).not.toBe(home.id)
    expect(action.target).not.toBe(button.id)
  })

  test('canvas interaction popover preserves target and transition settings and excludes the outer source frame on fallback', async () => {
    const { doc, home, button, detail, sheet } = actionSwitchDoc()
    doc.prototype!.interactions[button.id][0].actions[0] = {
      kind: 'navigate', target: sheet.id, transitionStyle: 'dissolve', durationMs: 500, easingCurve: 'linear',
    }
    const editor = editorFor(doc)
    editor.select([button.id])
    const link = {
      id: `${button.id}:0:0`, sourceId: button.id, targetId: sheet.id,
      from: { x: 100, y: 40 }, to: { x: 700, y: 100 }, c1: { x: 300, y: 40 }, c2: { x: 500, y: 100 }, offPage: false,
    }
    const interaction = () => editor.state.doc.prototype!.interactions[button.id][0]
    const action = () => interaction().actions[0]
    await render(<CanvasPrototypeInteractionPopover editor={editor} link={link}
      interaction={interaction()} action={action()} sourceId={button.id} eventIdx={0} actionIdx={0}
      document={editor.state.doc} displayView={{ x: 0, y: 0, zoom: 1 }} size={{ width: 900, height: 700 }}
      uiMode="figma" rulers={false} locale="en" onClose={() => {}} />)
    const trigger = mount.querySelector<HTMLButtonElement>('button[aria-label="Action"]')!
    await chooseOption(trigger, 'overlay')
    expect(action()).toMatchObject({
      kind: 'overlay', target: sheet.id, transitionStyle: 'dissolve', durationMs: 500, easingCurve: 'linear',
    })
    await chooseOption(mount.querySelector<HTMLButtonElement>('button[aria-label="Action"]')!, 'navigate')
    expect(action()).toMatchObject({
      kind: 'navigate', target: sheet.id, transitionStyle: 'dissolve', durationMs: 500, easingCurve: 'linear',
    })
    await chooseOption(mount.querySelector<HTMLButtonElement>('button[aria-label="Action"]')!, 'back')
    await chooseOption(mount.querySelector<HTMLButtonElement>('button[aria-label="Action"]')!, 'navigate')
    expect(action().target).toBe(detail.id)
    expect(action().target).not.toBe(home.id)
    expect(action().target).not.toBe(button.id)
  })

  test('DesignTools multi-select batches scroll behavior, overflow, device frame, and interactions', async () => {
    const doc = blank('Batch prototype')
    doc.schemaVersion = 39
    doc.designSystem = emptySystem()
    const home = node('frame', 0, 0, 240, 240); home.name = 'Home'
    const first = node('rectangle', 20, 20, 80, 40); first.name = 'BtnA'
    const second = node('rectangle', 120, 20, 80, 40); second.name = 'BtnB'
    const detail = node('frame', 300, 0, 240, 240); detail.name = 'Detail'
    home.children = [first.id, second.id]
    doc.nodes = { [home.id]: home, [first.id]: first, [second.id]: second, [detail.id]: detail }
    doc.pages[0].children = [home.id, detail.id]
    const editor = editorFor(doc)
    editor.select([first.id, second.id])
    await render(<DesignTools editor={editor} initialTab="prototype" embedded onClose={() => {}} />)

    const scrollTrigger = mount.querySelector<HTMLButtonElement>('button[data-testid="prototype-scroll-behavior"]')
    expect(scrollTrigger).not.toBeNull()
    await chooseOption(scrollTrigger!, 'fixed')
    expect(editor.state.doc.nodes[first.id].fixedToViewport).toBe(true)
    expect(editor.state.doc.nodes[second.id].fixedToViewport).toBe(true)
    await chooseOption(mount.querySelector<HTMLButtonElement>('button[data-testid="prototype-scroll-behavior"]')!, 'sticky')
    expect(editor.state.doc.nodes[first.id].stickyScroll).toBe(true)
    expect(editor.state.doc.nodes[second.id].stickyScroll).toBe(true)

    const add = [...mount.querySelectorAll<HTMLButtonElement>('button')].find(button => button.textContent === 'Add interaction')!
    expect(add).not.toBeNull()
    await act(async () => { add.click() })
    expect(editor.state.doc.prototype?.interactions[first.id]).toHaveLength(1)
    expect(editor.state.doc.prototype?.interactions[second.id]).toHaveLength(1)
    expect(mount.querySelectorAll('[data-testid="prototype-batch-interaction-summary"]')).toHaveLength(2)
    await act(async () => editor.undo())
    expect(editor.state.doc.prototype?.interactions[first.id]).toBeUndefined()
    expect(editor.state.doc.prototype?.interactions[second.id]).toBeUndefined()

    editor.select([home.id, detail.id])
    await render(<DesignTools editor={editor} initialTab="prototype" embedded onClose={() => {}} />)
    const overflow = mount.querySelector<HTMLButtonElement>('button[data-testid="prototype-overflow-scroll"]')
    const device = mount.querySelector<HTMLButtonElement>('button[data-testid="prototype-device-frame"]')
    expect(overflow).not.toBeNull()
    expect(device).not.toBeNull()
    await chooseOption(overflow!, 'both')
    expect(editor.state.doc.nodes[home.id].prototypeOverflow).toBe('both')
    expect(editor.state.doc.nodes[detail.id].prototypeOverflow).toBe('both')
    await chooseOption(mount.querySelector<HTMLButtonElement>('button[data-testid="prototype-device-frame"]')!, 'auto')
    expect(readPrototypeDevicePreset(editor.state.doc, editor.state.doc.nodes[home.id])).toBe('auto')
    expect(readPrototypeDevicePreset(editor.state.doc, editor.state.doc.nodes[detail.id])).toBe('auto')
    expect(() => validateDocument(editor.state.doc)).not.toThrow()
  })

  test('instance child can be wired, and DesignTools reads and writes its override interactions', async () => {
    const doc = blank('Instance wire inspection')
    doc.schemaVersion = 39
    doc.designSystem = emptySystem()
    const master = node('frame', 0, 0, 90, 58)
    master.component = { variants: {}, properties: {} }
    const child = node('rectangle', 4, 4, 40, 24)
    master.children = [child.id]
    const firstTarget = node('frame', 420, 0, 110, 80); firstTarget.name = 'FirstTarget'
    const secondTarget = node('frame', 580, 0, 110, 80); secondTarget.name = 'SecondTarget'
    doc.nodes = { [master.id]: master, [child.id]: child, [firstTarget.id]: firstTarget, [secondTarget.id]: secondTarget }
    doc.pages[0].children = [master.id, firstTarget.id, secondTarget.id]
    stampKeys(doc, master.id)
    const instanceId = insertInstance(doc, master.id, doc.pages[0].id, { x: 140, y: 0 })
    const editor = editorFor(doc)
    const inner = Object.values(editor.authoredDocument.nodes).find(node => node.instanceOrigin?.owner === instanceId)!
    const key = inner.instanceOrigin!.key
    const stored: Interaction[] = [{
      trigger: 'click',
      actions: [{ kind: 'navigate', target: firstTarget.id, transitionStyle: 'dissolve' }],
    }]
    editor.change('Set instance prototype interaction', draft => {
      draft.nodes[instanceId].instance!.overrides[key] = { prototypeInteractions: structuredClone(stored) }
    })
    editor.select([inner.id])
    await render(<PrototypeWire editor={editor} entries={scene(editor.state.doc, editor.state.page)}
      view={{ x: 0, y: 0, zoom: 1 }} locale="en" />)
    const edge = mount.querySelector<HTMLButtonElement>('[data-testid="prototype-wire-handle"]')!
    expect(edge).not.toBeNull()
    await act(async () => { edge.click() })
    const choice = mount.querySelector<HTMLButtonElement>('.prototype-wire-choice button[role="combobox"]')!
    expect(choice).not.toBeNull()
    await chooseOption(choice, secondTarget.id)
    expect(effectivePrototypeInteractions(editor.state.doc, inner.id)[0].actions[0]).toMatchObject({
      kind: 'navigate', target: secondTarget.id, transitionStyle: 'dissolve',
    })
    expect(editor.state.doc.prototype?.interactions[inner.id]).toBeUndefined()

    editor.select([inner.id])
    await render(<DesignTools editor={editor} initialTab="prototype" embedded onClose={() => {}} />)
    const targetSelect = mount.querySelector<HTMLButtonElement>('button[role="combobox"][aria-label="Action target"]')!
    expect(targetSelect).not.toBeNull()
    expect(targetSelect.dataset.value).toBe(secondTarget.id)
    await chooseOption(targetSelect, firstTarget.id)
    const override = editor.state.doc.nodes[instanceId].instance!.overrides[key].prototypeInteractions as Interaction[]
    expect(override[0].actions[0]).toMatchObject({ kind: 'navigate', target: firstTarget.id, transitionStyle: 'dissolve' })
    expect(editor.state.doc.prototype?.interactions[inner.id]).toBeUndefined()
  })
})

describe('#6192 Figma canvas wire drop, auto-open and head dragging', () => {
  function pointer(target: EventTarget, type: string, x: number, y: number) {
    const event = new dom.window.MouseEvent(type, { bubbles: true, cancelable: true, clientX: x, clientY: y, button: 0 })
    Object.defineProperties(event, { pointerId: { value: 7 }, isPrimary: { value: true }, pointerType: { value: 'mouse' } })
    target.dispatchEvent(event)
    return event
  }

  test('dropping a Figma wire opens interaction details, and head dragging redirects or disconnects it', async () => {
    const doc = blank('Figma wire details')
    doc.schemaVersion = 39
    const source = node('frame', 50, 50, 100, 100); source.name = 'Source'
    const target = node('frame', 300, 50, 100, 100); target.name = 'Target'
    const third = node('frame', 550, 50, 100, 100); third.name = 'Third'
    doc.nodes = { [source.id]: source, [target.id]: target, [third.id]: third }
    doc.pages[0].children = [source.id, target.id, third.id]
    const editor = editorFor(doc)
    editor.load(doc)
    editor.set({ view: { x: 0, y: 0, zoom: 1 }, snap: false, snapPixels: false })
    editor.select([source.id])
    setPrototypeTab('prototype')
    await render(<Canvas editor={editor} inspectorVisible={false} />)
    const handle = mount.querySelector<HTMLButtonElement>('[data-testid="prototype-wire-handle"]')!
    expect(handle).not.toBeNull()
    await act(async () => {
      pointer(handle, 'pointerdown', 150, 100)
      pointer(handle, 'pointermove', 350, 100)
      pointer(handle, 'pointerup', 350, 100)
    })
    expect(editor.state.doc.prototype?.interactions[source.id][0].actions[0]).toMatchObject({ kind: 'navigate', target: target.id })
    expect(mount.querySelector('[data-testid="prototype-interaction-popover"]')).not.toBeNull()

    const head = mount.querySelector<HTMLButtonElement>('[data-testid="prototype-wire-head"]')!
    expect(head).not.toBeNull()
    await act(async () => {
      pointer(head, 'pointerdown', 300, 100)
      pointer(head, 'pointermove', 600, 100)
      pointer(head, 'pointerup', 600, 100)
    })
    expect(editor.state.doc.prototype?.interactions[source.id][0].actions[0].target).toBe(third.id)
    expect(mount.querySelector('[data-testid="prototype-interaction-popover"]')).not.toBeNull()

    const movedHead = mount.querySelector<HTMLButtonElement>('[data-testid="prototype-wire-head"]')!
    await act(async () => {
      pointer(movedHead, 'pointerdown', 550, 100)
      pointer(movedHead, 'pointermove', 850, 600)
      pointer(movedHead, 'pointerup', 850, 600)
    })
    expect(editor.state.doc.prototype?.interactions[source.id]).toBeUndefined()
  })
})
