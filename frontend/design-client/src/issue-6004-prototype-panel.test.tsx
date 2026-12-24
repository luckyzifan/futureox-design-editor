// Regression contract for #6004: the Figma prototype panel must render saved
// interactions from the same canonical store the canvas and player use,
// including instance override interactions documented in the snapshot.
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { installDom, installTestGlobals } from './test-dom'
import { interfacePreference } from './interface-preference'
import { DesignTools } from './DesignTools'
import { Editor } from './engine'
import { blank, node, type DesignDocument } from './model'
import { emptySystem } from './design-system'
import type { Interaction } from './prototype'

const DOM_GLOBALS = [
  'window', 'document', 'navigator', 'HTMLElement', 'HTMLButtonElement', 'HTMLInputElement',
  'HTMLSelectElement', 'HTMLDetailsElement', 'HTMLCanvasElement', 'SVGElement', 'Element',
  'Node', 'Event', 'KeyboardEvent', 'MouseEvent', 'PointerEvent', 'InputEvent', 'ResizeObserver',
  'requestAnimationFrame', 'cancelAnimationFrame', 'localStorage', 'sessionStorage', 'crypto',
  'DOMRect', 'getComputedStyle',
] as const

let dom: ReturnType<typeof installDom> | null = null
let root: Root | null = null
let mount: HTMLDivElement | null = null
let editor: Editor | null = null

beforeEach(() => {
  dom = installDom(DOM_GLOBALS, '<!doctype html><html><body><div id="root"></div></body></html>')
  const matchMedia = (media: string) => ({
    matches: false, media, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {},
  })
  Object.defineProperty(dom.window, 'matchMedia', { configurable: true, value: matchMedia })
  installTestGlobals({
    IS_REACT_ACT_ENVIRONMENT: true,
    ResizeObserver: class { observe() {} unobserve() {} disconnect() {} },
    requestAnimationFrame: (cb: FrameRequestCallback) => setTimeout(() => cb(performance.now()), 0),
    cancelAnimationFrame: (id: number) => clearTimeout(id),
    matchMedia,
  })
  mount = document.getElementById('root') as HTMLDivElement
  root = createRoot(mount)
  interfacePreference.set({ locale: 'zh-CN', uiMode: 'figma' })
})

afterEach(async () => {
  if (root) await act(async () => { root?.unmount() })
  root = null
  mount = null
  editor?.dispose()
  editor = null
  interfacePreference.reset()
  dom?.window.close()
  dom = null
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

function documentWithVariables() {
  const doc = blank('117')
  doc.schemaVersion = 41
  const system = emptySystem()
  system.collections.c = { name: '测试集合', modes: ['Default'], defaultMode: 'Default' }
  system.activeModes.c = 'Default'
  system.variables.count = { name: '测试数字量', collection: 'c', kind: 'number', values: { Default: 0 } }
  system.variables.color = { name: '试颜量', collection: 'c', kind: 'color', values: { Default: '#000000' } }
  doc.designSystem = system
  return doc
}

describe('#6004 Figma prototype panel interaction cards', () => {
  test('lists a saved click interaction with its condition, variable actions and conditional branch', async () => {
    const doc = documentWithVariables()
    const frame = node('frame', 0, 0, 1922, 1080)
    frame.name = '117'
    const other = node('frame', 2100, 0, 320, 240)
    other.name = 'Target'
    doc.nodes = { [frame.id]: frame, [other.id]: other }
    doc.pages[0].children = [frame.id, other.id]
    const interaction: Interaction = {
      trigger: 'click',
      condition: { variable: 'count', equals: 0 },
      actions: [
        { kind: 'set-variable', target: 'color', value: '#ffffff' },
        { kind: 'back' },
        {
          kind: 'if',
          expression: {
            kind: 'binary', op: 'gt',
            left: { kind: 'variable', id: 'count' },
            right: { kind: 'literal', value: 0 },
          },
          thenActions: [{ kind: 'navigate', target: other.id, transitionStyle: 'none' }],
          elseActions: [],
        },
      ],
    }
    doc.prototype = {
      startNode: frame.id,
      flows: [{ id: 'flow-1', name: 'Flow 1', startNode: frame.id }],
      interactions: { [frame.id]: [interaction] },
    }
    editor = new Editor(doc)
    editor.select([frame.id])
    await act(async () => {
      root!.render(<DesignTools editor={editor!} initialTab="prototype" onClose={() => {}} />)
    })
    const cards = mount!.querySelectorAll<HTMLElement>('.interaction-card')
    expect(cards).toHaveLength(1)
    expect(cards[0].querySelector<HTMLButtonElement>('button[role="combobox"][aria-label="交互触发"]')?.dataset.value).toBe('click')
    expect(cards[0].querySelector<HTMLButtonElement>('button[role="combobox"][aria-label="条件变量"]')?.dataset.value).toBe('count')
    expect(cards[0].textContent).toContain('测试数字量')
    expect(cards[0].textContent).toContain('试颜量')
    expect(cards[0].textContent).toContain('返回')
    const flowName = mount!.querySelector<HTMLInputElement>('input[aria-label^="流程名称"]')
    expect(flowName?.value).toBe('Flow 1')
  })

  test('lists and edits a saved click interaction stored on an instance override', async () => {
    const doc = documentWithVariables()
    const master = node('frame', 0, 0, 120, 60)
    master.name = 'Button'
    master.component = { variants: {}, properties: {} }
    const frame = node('frame', 0, 0, 360, 240)
    frame.name = 'Screen'
    const target = node('frame', 400, 0, 320, 240)
    target.name = 'Target'
    const instance = node('frame', 40, 40, 120, 60)
    instance.name = 'Instance Button'
    const stored: Interaction[] = [{
      trigger: 'click',
      condition: { variable: 'count', equals: 0 },
      actions: [{ kind: 'navigate', target: target.id, transitionStyle: 'none' }],
    }]
    instance.instance = {
      componentId: master.id,
      overrides: { $root: { prototypeInteractions: structuredClone(stored) } },
      propertyValues: {},
    }
    frame.children = [instance.id]
    for (const item of [master, frame, target, instance]) doc.nodes[item.id] = item
    doc.pages[0].children = [master.id, frame.id, target.id]
    doc.prototype = { interactions: {} }
    editor = new Editor(doc)
    editor.select([instance.id])
    await act(async () => {
      root!.render(<DesignTools editor={editor!} initialTab="prototype" onClose={() => {}} />)
    })
    const cards = () => mount!.querySelectorAll<HTMLElement>('.interaction-card')
    expect(cards()).toHaveLength(1)
    const trigger = cards()[0].querySelector<HTMLButtonElement>('button[role="combobox"][aria-label="交互触发"]')!
    expect(trigger.dataset.value).toBe('click')
    await act(async () => trigger.click())
    const hover = document.querySelector<HTMLButtonElement>('[role="option"][data-value="hover"]')
    if (!hover) throw new Error('missing hover trigger')
    await act(async () => hover.click())
    const written = editor.state.doc.nodes[instance.id].instance!.overrides.$root.prototypeInteractions as Interaction[]
    expect(written[0].trigger).toBe('hover')
    expect(editor.state.doc.prototype?.interactions[instance.id]).toBeUndefined()

    const add = [...mount!.querySelectorAll<HTMLButtonElement>('button')].find(button => button.textContent?.includes('添加交互'))!
    await act(async () => { add.click() })
    const added = editor.state.doc.nodes[instance.id].instance!.overrides.$root.prototypeInteractions as Interaction[]
    expect(added).toHaveLength(2)
    expect(added[0].trigger).toBe('hover')
    expect(editor.state.doc.prototype?.interactions[instance.id]).toBeUndefined()
  })
})
