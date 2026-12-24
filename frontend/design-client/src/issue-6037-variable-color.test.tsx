// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, expect, test, vi } from 'vitest'
import { Editor } from './engine'
import { Inspector } from './Inspector'
import { PendingEditContext } from './pending-edit-context'
import { interfacePreference } from './interface-preference'
import { blank, effect, node, paint, type DesignDocument } from './model'
import { emptySystem } from './design-system'
import { createGlassEffect } from './GlassEffectPanel'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let root: Root | undefined
let host: HTMLDivElement | undefined
let editor: Editor | undefined

afterEach(async () => {
  if (root) await act(async () => root!.unmount())
  root = undefined
  editor?.dispose()
  editor = undefined
  host?.remove()
  host = undefined
  interfacePreference.reset()
  vi.restoreAllMocks()
  document.body.replaceChildren()
})

function colorDoc(extra?: (doc: DesignDocument, shape: ReturnType<typeof node>) => void) {
  const doc = blank('Variable Color #6037')
  doc.schemaVersion = 8
  const system = doc.designSystem = emptySystem()
  system.collections.theme = { name: 'Theme', modes: ['Light', 'Dark'], defaultMode: 'Light' }
  system.activeModes.theme = 'Light'
  system.variables.brand = { name: 'Brand', collection: 'theme', kind: 'color', values: { Light: '#ff0000', Dark: '#0000ff' } }
  system.variables.accent = { name: 'Accent', collection: 'theme', kind: 'color', values: { Light: '#00aa44', Dark: '#00ff88' } }
  const shape = node('rectangle', 0, 0, 100, 80)
  doc.nodes[shape.id] = shape
  doc.pages[0].children = [shape.id]
  extra?.(doc, shape)
  return { doc, shape }
}

async function mountInspector(doc: DesignDocument, id: string) {
  interfacePreference.set({ uiMode: 'sketch', locale: 'zh-CN' })
  editor = new Editor(doc)
  editor.select([id])
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
  await act(async () => {
    root!.render(<PendingEditContext.Provider value={editor!}><Inspector editor={editor!} /></PendingEditContext.Provider>)
  })
  return host
}

function field(label: string) {
  return document.querySelector<HTMLInputElement>(`input[aria-label="${label}"]`)!
}

function button(label: string) {
  return [...document.querySelectorAll<HTMLButtonElement>('button')].find(item =>
    item.textContent?.trim() === label || item.getAttribute('aria-label') === label)!
}

async function type(input: HTMLInputElement, value: string) {
  await act(async () => {
    input.focus()
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, value)
    input.dispatchEvent(new Event('input', { bubbles: true }))
    input.dispatchEvent(new Event('change', { bubbles: true }))
  })
}

async function commit(input: HTMLInputElement, value: string) {
  await type(input, value)
  await act(async () => { input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })) })
}

async function bindVariableInDialog(path: string, variableId: string) {
  const swatch = document.querySelector<HTMLButtonElement>(`button[aria-label="${path}"]`)!
  await act(async () => { swatch.click() })
  await act(async () => { button('变量').click() })
  const option = document.querySelector<HTMLButtonElement>(`[role="option"][data-variable-id="${variableId}"]`)!
  expect(option).toBeTruthy()
  await act(async () => { option.click() })
}

async function openGlassPopover(container: HTMLElement) {
  const trigger = container.querySelector<HTMLButtonElement>('.glass-settings-trigger')!
  const popover = container.querySelector<HTMLElement>('.glass-settings-popover')!
  let open = false
  const matches = popover.matches.bind(popover)
  Object.defineProperty(popover, 'matches', { configurable: true, value: (selector: string) => selector === ':popover-open' ? open : matches(selector) })
  Object.defineProperties(popover, {
    showPopover: { configurable: true, value: () => { open = true; popover.dispatchEvent(new Event('toggle')) } },
    hidePopover: { configurable: true, value: () => { open = false; popover.dispatchEvent(new Event('toggle')) } },
  })
  trigger.getBoundingClientRect = () => ({ left: 100, top: 100, right: 124, bottom: 124, width: 24, height: 24, x: 100, y: 100, toJSON() { return {} } } as DOMRect)
  await act(async () => { trigger.click() })
}

test('#6037 editing opacity on a Color Variable bound fill keeps the binding (inline and popover)', async () => {
  const { doc, shape } = colorDoc((document, target) => {
    target.fills = [paint('#ff0000')]
    target.bindings = { 'fills.0.color': 'brand' }
  })
  await mountInspector(doc, shape.id)
  const fillSection = host!.querySelector<HTMLElement>('[data-property-section="fill"]')!
  const inlineAlpha = fillSection.querySelector<HTMLInputElement>('.paint-inline-alpha input')!
  expect(inlineAlpha).not.toBeNull()
  await commit(inlineAlpha, '42')
  expect(editor!.authoredDocument.nodes[shape.id].bindings?.['fills.0.color']).toBe('brand')
  expect(editor!.authoredDocument.nodes[shape.id].fills[0].opacity).toBeCloseTo(0.42, 5)

  await act(async () => { fillSection.querySelector<HTMLButtonElement>('button[aria-label="颜色"]')!.click() })
  const dialog = document.querySelector<HTMLElement>('[role="dialog"]')!
  expect(dialog).not.toBeNull()
  const opacity = dialog.querySelector<HTMLInputElement>('input[aria-label="填充不透明度 %"]')!
  await type(opacity, '25')
  await act(async () => { button('应用').click() })
  expect(editor!.authoredDocument.nodes[shape.id].bindings?.['fills.0.color']).toBe('brand')
  expect(editor!.authoredDocument.nodes[shape.id].fills[0].opacity).toBeCloseTo(0.25, 5)
  editor!.change('dark', draft => { draft.designSystem!.activeModes.theme = 'Dark' })
  expect(editor!.state.doc.nodes[shape.id].fills[0].color).toBe('#0000ff')
  expect(editor!.authoredDocument.nodes[shape.id].fills[0].opacity).toBeCloseTo(0.25, 5)
})

test('#6037 shadow, Tint and glass tint color wells bind local Color Variables', async () => {
  const { doc, shape } = colorDoc((document, target) => {
    target.fills = [paint('#101010')]
    target.effects = [{ ...effect('shadow'), opacity: 0.5 }]
    const group = node('group', 200, 0, 100, 80)
    group.fills = [paint('#123456')]
    const child = node('rectangle', 0, 0, 40, 40)
    group.children = [child.id]
    document.nodes[group.id] = group
    document.nodes[child.id] = child
    document.pages[0].children.push(group.id)
    const glass = node('rectangle', 0, 120, 100, 80)
    glass.effects = [createGlassEffect('sketch')]
    document.nodes[glass.id] = glass
    document.pages[0].children.push(glass.id)
    // Expose ids on the closure fixture for assertions.
    ;(document as unknown as { _ids?: Record<string, string> })._ids = { group: group.id, glass: glass.id }
  })
  await mountInspector(doc, shape.id)
  // Shadow
  await bindVariableInDialog('阴影颜色', 'brand')
  expect(editor!.authoredDocument.nodes[shape.id].bindings?.['effects.0.color']).toBe('brand')
  expect(editor!.state.doc.nodes[shape.id].effects[0].color).toBe('#ff0000')

  // Tint on a plain group
  const ids = (doc as unknown as { _ids: Record<string, string> })._ids
  await act(async () => { editor!.select([ids.group]) })
  await bindVariableInDialog('色调颜色', 'accent')
  expect(editor!.authoredDocument.nodes[ids.group].bindings?.['fills.0.color']).toBe('accent')

  // Glass tint
  await act(async () => { editor!.select([ids.glass]) })
  await openGlassPopover(host!)
  const material = host!.querySelector<HTMLSelectElement>('select[aria-label="玻璃材质"]')!
  await act(async () => {
    material.value = 'tinted'
    material.dispatchEvent(new Event('change', { bubbles: true }))
  })
  await bindVariableInDialog('玻璃染色', 'brand')
  expect(editor!.authoredDocument.nodes[ids.glass].bindings?.['effects.0.glass.tintColor']).toBe('brand')
  expect(editor!.state.doc.nodes[ids.glass].effects[0].glass?.tintColor).toBe('#ff0000')
})

test('#6037 Sketch shadow row context menu converts drop/inner shadows and section headings expose selective paste', async () => {
  const { doc, shape } = colorDoc((_, target) => {
    target.fills = [paint('#ff0000')]
    target.strokes = []
    target.effects = [{ ...effect('shadow'), shadowKnockout: true, sketchShadowOffset: true }]
  })
  await mountInspector(doc, shape.id)
  const row = host!.querySelector<HTMLElement>('.sketch-shadow-row-shell')!
  expect(row).not.toBeNull()
  await act(async () => {
    row.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 300, clientY: 200, button: 2 }))
  })
  const menu = document.querySelector<HTMLElement>('.inspector-row-context-menu')!
  expect(menu).not.toBeNull()
  const changeKind = menu.querySelector<HTMLButtonElement>('[data-menu-command="change-shadow-kind"]')!
  expect(changeKind).not.toBeNull()
  await act(async () => { changeKind.click() })
  const converted = editor!.authoredDocument.nodes[shape.id].effects[0]
  expect(converted.kind).toBe('inner-shadow')
  expect(converted.shadowKnockout).toBeUndefined()

  // Section-title context menus expose selective paste and swap commands.
  const shadowsHeading = host!.querySelector<HTMLElement>('[data-property-section="shadows"] h3')!
  await act(async () => {
    shadowsHeading.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 320, clientY: 140, button: 2 }))
  })
  const sectionMenu = document.querySelector<HTMLElement>('.inspector-section-context-menu')!
  expect(sectionMenu).not.toBeNull()
  for (const command of ['paste-shadows', 'paste-replace-shadows', 'paste-inner-shadows', 'paste-replace-inner-shadows']) {
    expect(sectionMenu.querySelector(`[data-menu-command="${command}"]`), command).not.toBeNull()
  }
  await act(async () => { sectionMenu.querySelector<HTMLButtonElement>('[data-menu-command="paste-shadows"]')!.click() })

  const fillHeading = host!.querySelector<HTMLElement>('[data-property-section="fill"] h3')!
  await act(async () => {
    fillHeading.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 320, clientY: 120, button: 2 }))
  })
  const fillMenu = document.querySelector<HTMLElement>('.inspector-section-context-menu')!
  for (const command of ['paste-fills', 'paste-replace-fills', 'paste-image-as-fill', 'swap-fills-and-strokes']) {
    expect(fillMenu.querySelector(`[data-menu-command="${command}"]`), command).not.toBeNull()
  }
})
