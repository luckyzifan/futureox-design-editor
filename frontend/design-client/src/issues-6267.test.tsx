// @vitest-environment jsdom
// Focused regression checks for #6267. jsdom + real Editor; no GPU/native claim.
import { installDom, installTestGlobals } from './test-dom'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { Editor } from './engine'
import { blank, node, validateDocument, type DesignDocument } from './model'
import { interfacePreference } from './interface-preference'
import { PendingEditContext } from './pending-edit-context'
import { PrototypeFlowsPanel } from './PrototypeFlowsPanel'
import { SketchInteractionPanel } from './SketchInteractionPanel'
import { CanvasPrototypeInteractionPopover } from './CanvasPrototypeInteractionPopover'
import { DesignTools } from './DesignTools'
import { invalidatedFlowStarts, updatePrototypeFlow } from './prototype-flows'
import { initialPrototype, prototypeEvent } from './prototype'

let dom: ReturnType<typeof installDom>
let root: Root | undefined
const editors: Editor[] = []

beforeEach(() => {
  dom = installDom([
    'window', 'document', 'navigator', 'HTMLElement', 'HTMLButtonElement', 'HTMLInputElement',
    'HTMLSelectElement', 'HTMLTextAreaElement', 'Element', 'Node', 'Event', 'MouseEvent',
    'KeyboardEvent', 'CompositionEvent', 'PointerEvent', 'FocusEvent', 'localStorage',
  ], '<!doctype html><html><body></body></html>', 'https://design.invalid/')
  installTestGlobals({ IS_REACT_ACT_ENVIRONMENT: true, requestAnimationFrame: () => 1, cancelAnimationFrame: () => {} })
  interfacePreference.reset()
  interfacePreference.set({ locale: 'zh-CN', uiMode: 'figma' })
  document.body.innerHTML = ''
})

afterEach(async () => {
  if (root) await act(async () => root?.unmount())
  root = undefined
  for (const editor of editors.splice(0)) editor.dispose()
  interfacePreference.reset()
  dom.window.close()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

function editorFor(doc: DesignDocument) {
  const editor = new Editor(doc)
  editors.push(editor)
  return editor
}

function mount(render: () => React.ReactNode) {
  const host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
  const cycle = () => act(async () => { root?.render(render()) })
  return { host, cycle }
}

function setInputValue(input: HTMLInputElement, value: string) {
  input.focus()
  Object.getOwnPropertyDescriptor(dom.window.HTMLInputElement.prototype, 'value')?.set?.call(input, value)
  input.dispatchEvent(new dom.window.Event('input', { bubbles: true }))
}

function pressEnter(input: HTMLInputElement) {
  input.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }))
}

async function chooseSketchOption(label: string, value: string) {
  const trigger = document.querySelector<HTMLButtonElement>(`[role="combobox"][aria-label="${label}"]`)
  if (!trigger) throw new Error('missing control ' + label)
  await act(async () => { trigger.click() })
  const list = document.getElementById(trigger.getAttribute('aria-controls') ?? '')
  const option = list?.querySelector<HTMLButtonElement>(`[role="option"][data-value="${value}"]`)
  if (!option) throw new Error('missing option ' + label)
  await act(async () => { option.click() })
}

function prototypeDoc() {
  const doc = blank('Prototype 6267')
  doc.schemaVersion = 38
  const a = node('frame', 0, 0, 200, 200); a.name = 'Screen A'
  const b = node('frame', 240, 0, 200, 200); b.name = 'Screen B'
  const button = node('rectangle', 20, 20, 80, 40); button.name = 'Go'
  a.children = [button.id]
  doc.nodes = { [a.id]: a, [b.id]: b, [button.id]: button }
  doc.pages[0].children = [a.id, b.id]
  doc.prototype = { interactions: { [button.id]: [{ trigger: 'click', actions: [
    { kind: 'navigate', target: b.id, transitionStyle: 'none' },
  ] }] } }
  return { doc, a, b, button }
}

function mountPopover(editor: Editor, sourceId: string, targetId: string, actionIdx = 0) {
  const link = {
    id: `${sourceId}:0:${actionIdx}`, sourceId, targetId,
    from: { x: 20, y: 20 }, to: { x: 120, y: 20 }, c1: { x: 40, y: 20 }, c2: { x: 100, y: 20 }, offPage: false,
  }
  return mount(() => {
    const interaction = editor.state.doc.prototype?.interactions[sourceId]?.[0]
    const action = interaction?.actions[actionIdx]
    if (!interaction || !action) return null
    return <CanvasPrototypeInteractionPopover editor={editor} link={link}
      interaction={interaction} action={action} sourceId={sourceId} eventIdx={0} actionIdx={actionIdx}
      document={editor.state.doc} displayView={{ x: 0, y: 0, zoom: 1 }} size={{ width: 900, height: 700 }}
      uiMode="figma" rulers={false} locale="en" onClose={() => {}} />
  })
}

test('flow descriptions clear through the panel and reject control characters', async () => {
  const doc = blank('Flows'), frame = node('frame', 0, 0, 120, 80)
  doc.schemaVersion = 35
  doc.nodes[frame.id] = frame
  doc.pages[0].children = [frame.id]
  doc.prototype = {
    flows: [{ id: 'flow-1', name: 'Flow 1', startNode: frame.id, description: 'Checkout flow' }],
    interactions: {},
  }
  const editor = editorFor(doc)
  const { host, cycle } = mount(() => <PendingEditContext.Provider value={editor}>
    <PrototypeFlowsPanel editor={editor} doc={editor.state.doc} pageId={doc.pages[0].id} selection={[frame.id]} onPreview={() => {}} />
  </PendingEditContext.Provider>)
  await cycle()
  const description = () => host.querySelector<HTMLInputElement>('input[aria-label="流程描述 · Flow 1"]')
  const input = description()
  expect(input?.value).toBe('Checkout flow')
  if (!input) throw new Error('missing flow description')

  await act(async () => setInputValue(input, ''))
  const cleared = description()
  if (!cleared) throw new Error('missing cleared flow description')
  await act(async () => pressEnter(cleared))
  expect(editor.state.doc.prototype?.flows?.[0]?.description).toBeUndefined()
  expect('description' in editor.state.doc.prototype!.flows![0]).toBe(false)
  validateDocument(editor.state.doc)

  await cycle()
  await act(async () => { editor.undo() })
  await cycle()
  const restored = description()
  expect(restored?.value).toBe('Checkout flow')
  if (!restored) throw new Error('missing restored flow description')

  await act(async () => setInputValue(restored, 'bad\u0001description'))
  await act(async () => pressEnter(restored))
  expect(editor.state.doc.prototype?.flows?.[0]?.description).toBe('Checkout flow')
  expect(restored.getAttribute('aria-invalid')).toBe('true')
  expect(() => updatePrototypeFlow(structuredClone(editor.state.doc), doc.pages[0].id, 'flow-1', { description: 'bad\u0001' }))
    .toThrow('无效的流程描述')
})

test('flow starts nested into a frame or component set are pruned on structural edits', () => {
  const doc = blank('Flow invalidation')
  doc.schemaVersion = 35
  const outer = node('frame', 0, 0, 200, 200)
  const nested = node('frame', 240, 0, 200, 200)
  const variant = node('frame', 480, 0, 200, 200)
  variant.component = { variants: { State: 'A' }, properties: {} }
  const set = node('section', 720, 0, 220, 220)
  set.componentSet = true
  doc.nodes = { [outer.id]: outer, [nested.id]: nested, [variant.id]: variant, [set.id]: set }
  doc.pages[0].children = [outer.id, nested.id, variant.id, set.id]
  doc.prototype = {
    flows: [
      { id: 'nested', name: 'Nested flow', startNode: nested.id },
      { id: 'variant', name: 'Variant flow', startNode: variant.id },
    ],
    interactions: {},
  }
  const before = structuredClone(doc)
  const after = structuredClone(doc)
  after.nodes[outer.id].children.push(nested.id)
  after.pages[0].children = after.pages[0].children.filter(id => id !== nested.id)
  after.nodes[set.id].children.push(variant.id)
  after.pages[0].children = after.pages[0].children.filter(id => id !== variant.id)
  expect(invalidatedFlowStarts(before, after)).toEqual([nested.id, variant.id])

  const editor = editorFor(doc)
  editor.reparent(nested.id, outer.id)
  expect(editor.state.doc.prototype?.flows?.map(flow => flow.id)).toEqual(['variant'])
  editor.reparent(variant.id, set.id)
  expect(editor.state.doc.prototype?.flows).toBeUndefined()
})

test('Sketch visibility mode reads the set-visibility action and supports a mixed selection', async () => {
  interfacePreference.set({ uiMode: 'sketch', locale: 'zh-CN' })
  const doc = blank('Sketch visibility')
  doc.schemaVersion = 38
  const frame = node('frame', 0, 0, 320, 640); frame.name = '目标画框'
  const first = node('rectangle', 20, 30, 80, 40); first.name = '按钮一'
  const second = node('rectangle', 120, 30, 80, 40); second.name = '按钮二'
  doc.nodes = { [frame.id]: frame, [first.id]: first, [second.id]: second }
  doc.pages[0].children = [frame.id, first.id, second.id]
  doc.prototype = {
    interactions: {
      [first.id]: [{ trigger: 'click', actions: [
        { kind: 'navigate', target: frame.id, transitionStyle: 'none' },
        { kind: 'set-visibility', target: frame.id, value: 'hide' },
      ] }],
      [second.id]: [{ trigger: 'click', actions: [
        { kind: 'navigate', target: frame.id, transitionStyle: 'none' },
        { kind: 'set-visibility', target: frame.id, value: 'show' },
      ] }],
    },
  }
  const editor = editorFor(doc)
  editor.select([first.id])
  const { host, cycle } = mount(() => <SketchInteractionPanel editor={editor} doc={editor.state.doc}
    selection={editor.state.selection} armed={false} />)
  await cycle()
  const select = () => host.querySelector<HTMLButtonElement>('[role="combobox"][aria-label="显隐方式"]')
  expect(select()?.dataset.value).toBe('hide')

  await chooseSketchOption('显隐方式', 'toggle')
  expect(editor.state.doc.prototype?.interactions[first.id][0].actions[1].value).toBe('toggle')
  await cycle()
  expect(select()?.dataset.value).toBe('toggle')
  await chooseSketchOption('显隐方式', 'hide')
  expect(editor.state.doc.prototype?.interactions[first.id][0].actions[1].value).toBe('hide')

  await act(async () => { editor.select([first.id, second.id]) })
  await cycle()
  expect(select()?.dataset.value).toBe('__mixed__')
  await act(async () => { select()?.click() })
  const list = document.getElementById(select()?.getAttribute('aria-controls') ?? '')
  expect(list?.querySelector('[role="option"][data-value="__mixed__"]')?.textContent).toContain('混合')
})

test('canvas popover keeps scroll reset mutually exclusive and shows behavior switches for Instant', async () => {
  interfacePreference.set({ uiMode: 'figma', locale: 'en' })
  const { doc, button, b } = prototypeDoc()
  const editor = editorFor(doc)
  const { host, cycle } = mountPopover(editor, button.id, b.id)
  await cycle()
  const action0 = () => editor.state.doc.prototype!.interactions[button.id][0].actions[0]
  const preserve = () => host.querySelector<HTMLInputElement>('input[aria-label="Preserve scroll position"]')
  const reset = () => host.querySelector<HTMLInputElement>('input[aria-label="Reset scroll position"]')

  const behaviors = host.querySelector('[data-testid="prototype-transition-behaviors"]')
  expect(behaviors?.querySelectorAll('input[type="checkbox"]')).toHaveLength(4)
  expect(preserve()).not.toBeNull()
  expect(reset()).not.toBeNull()
  expect(host.querySelector('input[aria-label="Reset component state"]')).not.toBeNull()
  expect(host.querySelector('input[aria-label="Reset video state"]')).not.toBeNull()
  expect(host.querySelector('input[aria-label="Smart Animate matching layers"]')).toBeNull()

  await act(async () => { preserve()?.click() })
  expect(action0().transitionPreserveScroll).toBe(true)
  await cycle()
  expect(preserve()?.checked).toBe(true)

  await act(async () => { reset()?.click() })
  expect(action0().transitionResetScrollPosition).toBe(true)
  expect(action0().transitionPreserveScroll).toBeUndefined()
  await cycle()
  expect(reset()?.checked).toBe(true)
  expect(preserve()?.checked).toBe(false)

  await act(async () => { preserve()?.click() })
  expect(action0().transitionPreserveScroll).toBe(true)
  expect(action0().transitionResetScrollPosition).toBeUndefined()
  await cycle()
  expect(preserve()?.checked).toBe(true)
  expect(reset()?.checked).toBe(false)

  await act(async () => {
    editor.change('Conflicting scroll flags', draft => {
      const action = draft.prototype!.interactions[button.id][0].actions[0]
      action.transitionPreserveScroll = true
      action.transitionResetScrollPosition = true
    })
  })
  await cycle()
  expect(reset()?.checked).toBe(true)
  expect(preserve()?.checked).toBe(false)
})

test('DesignTools keeps preserve and reset scroll mutually exclusive', async () => {
  interfacePreference.set({ uiMode: 'figma', locale: 'zh-CN' })
  const { doc, button } = prototypeDoc()
  const editor = editorFor(doc)
  editor.select([button.id])
  const { host, cycle } = mount(() => <PendingEditContext.Provider value={editor}>
    <DesignTools editor={editor} initialTab="prototype" embedded onClose={() => {}} />
  </PendingEditContext.Provider>)
  await cycle()
  const action0 = () => editor.state.doc.prototype!.interactions[button.id][0].actions[0]
  const locate = (zh: string, en: string) =>
    host.querySelector<HTMLInputElement>(`input[aria-label="${zh}"], input[aria-label="${en}"]`)
  const preserve = () => locate('保留滚动位置', 'Preserve scroll position')
  const reset = () => locate('重置滚动位置', 'Reset scroll position')
  expect(preserve()).not.toBeNull()
  expect(reset()).not.toBeNull()

  await act(async () => { preserve()?.click() })
  expect(action0().transitionPreserveScroll).toBe(true)
  await act(async () => { reset()?.click() })
  expect(action0().transitionResetScrollPosition).toBe(true)
  expect(action0().transitionPreserveScroll).toBeUndefined()
  await act(async () => { preserve()?.click() })
  expect(action0().transitionPreserveScroll).toBe(true)
  expect(action0().transitionResetScrollPosition).toBeUndefined()
})

test('Back honors transitionResetScrollPosition while default Back still preserves scroll', () => {
  const doc = blank('Back scroll reset')
  doc.schemaVersion = 38
  const a = node('frame', 0, 0, 100, 100)
  const b = node('frame', 120, 0, 100, 100)
  const next = node('rectangle', 10, 10, 40, 20); next.name = 'Next'
  const resetBack = node('rectangle', 10, 40, 40, 20); resetBack.name = 'ResetBack'
  const normalBack = node('rectangle', 10, 70, 40, 20); normalBack.name = 'NormalBack'
  a.children = [next.id]
  b.children = [resetBack.id, normalBack.id]
  doc.nodes = {
    [a.id]: a, [b.id]: b, [next.id]: next, [resetBack.id]: resetBack, [normalBack.id]: normalBack,
  }
  doc.pages[0].children = [a.id, b.id]
  doc.prototype = {
    startNode: a.id,
    interactions: {
      [next.id]: [{ trigger: 'click', actions: [{ kind: 'navigate', target: b.id, transitionStyle: 'none' }] }],
      [resetBack.id]: [{ trigger: 'click', actions: [
        { kind: 'back', transitionStyle: 'none', transitionResetScrollPosition: true },
      ] }],
      [normalBack.id]: [{ trigger: 'click', actions: [{ kind: 'back', transitionStyle: 'none' }] }],
    },
  }
  const state = prototypeEvent(doc, initialPrototype(doc, a.id), next.id, 'click')
  expect(state.current).toBe(b.id)
  const reset = prototypeEvent(doc, state, resetBack.id, 'click')
  expect(reset.current).toBe(a.id)
  expect(reset.navigation?.preserveScroll).toBe(false)
  const normal = prototypeEvent(doc, state, normalBack.id, 'click')
  expect(normal.current).toBe(a.id)
  expect(normal.navigation?.preserveScroll).toBe(true)
})
