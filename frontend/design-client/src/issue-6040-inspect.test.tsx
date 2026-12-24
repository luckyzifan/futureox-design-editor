// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { setSketchNodeBinding } from './sketch-node-bindings'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { DevInspector } from './DevInspector'
import { emptySystem } from './design-system'
import { Editor } from './engine'
import { interfacePreference } from './interface-preference'
import { blank, node, paint, stroke, type DesignDocument } from './model'

let root: Root | undefined
let editor: Editor | undefined
let host: HTMLDivElement | undefined

beforeEach(() => {
  document.body.innerHTML = ''
  host = document.createElement('div')
  document.body.append(host)
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  interfacePreference.reset()
  interfacePreference.set({ locale: 'en', uiMode: 'sketch' })
  localStorage.clear()
})

afterEach(async () => {
  if (root) await act(async () => root?.unmount())
  root = undefined
  editor?.dispose()
  editor = undefined
  host?.remove()
  host = undefined
  delete (window as unknown as { coreDesktop?: unknown }).coreDesktop
  interfacePreference.reset()
  localStorage.clear()
  document.body.replaceChildren()
  vi.restoreAllMocks()
})

async function mount(doc: DesignDocument, selection: string[]) {
  editor = new Editor(doc)
  root = createRoot(host!)
  await act(async () => {
    root?.render(<DevInspector editor={editor!} document={editor!.state.doc} page={editor!.state.page}
      selection={selection} locale="en" syntax="css" onSyntaxChange={() => {}} />)
  })
}

function clipboardWrites() {
  const writes: string[] = []
  ;(window as unknown as { coreDesktop?: unknown }).coreDesktop = {
    version: 1,
    clipboard: { write: async (payload: { text?: string }) => { writes.push(payload.text ?? ''); return { status: 'ok' as const } } },
  }
  return writes
}

function rowByLabel(label: string) {
  return [...document.querySelectorAll<HTMLElement>('[data-testid="dev-property-row"]')]
    .find(row => row.querySelector('dt')?.textContent === label)
}

test('#6040 Inspect rows, content, group headings and properties copy to the clipboard', async () => {
  const doc = blank('Inspect copy')
  doc.schemaVersion = 10
  const shape = node('rectangle', 10, 20, 120, 80)
  shape.name = 'Card'
  shape.fills = [paint('#336699')]
  shape.strokes = [{ ...stroke('#112233', 2), dash: '8 4', dashOffset: 2, cap: 'round', join: 'bevel' }]
  const text = node('text', 0, 110, 100, 24)
  text.name = 'Caption'
  text.text = 'Hello raw text'
  doc.nodes[shape.id] = shape
  doc.nodes[text.id] = text
  doc.pages[0].children = [shape.id, text.id]
  const writes = clipboardWrites()
  await mount(doc, [shape.id])
  const widthRow = rowByLabel('Width')!
  expect(widthRow.querySelector('dd')?.textContent).toBe('120')
  await act(async () => { widthRow.click() })
  expect(writes.at(-1)).toBe('120')
  const layout = document.querySelector<HTMLElement>('[data-testid="dev-property-group-layout"]')!
  await act(async () => { layout.querySelector('button')!.click() })
  expect(writes.at(-1)).toContain('Width: 120')
  expect(writes.at(-1)).toContain('Height: 80')
  const strokeText = [...document.querySelectorAll<HTMLElement>('[data-testid="dev-property-row"]')]
    .find(row => row.querySelector('dt')?.textContent === 'Stroke')!.querySelector('dd')!.textContent
  expect(strokeText).toContain('Dash 8 4 (offset 2)')
  expect(strokeText).toContain('Cap round')
  expect(strokeText).toContain('Join bevel')
  await act(async () => root?.unmount())
  root = undefined
  editor?.dispose()
  await mount(doc, [text.id])
  const contentRow = rowByLabel('Content')!
  expect(contentRow.querySelector('dd')?.textContent).toBe('Hello raw text')
  await act(async () => { contentRow.click() })
  expect(writes.at(-1)).toBe('Hello raw text')
})

test('#6040 Inspect color formats switch, format Obj-C/Swift values, and remember the choice', async () => {
  const doc = blank('Inspect colors')
  doc.schemaVersion = 10
  const shape = node('rectangle', 0, 0, 100, 60)
  shape.fills = [paint('#336699')]
  doc.nodes[shape.id] = shape
  doc.pages[0].children = [shape.id]
  await mount(doc, [shape.id])
  const fillValue = () => [...document.querySelectorAll<HTMLElement>('[data-testid="dev-property-row"]')]
    .find(row => row.querySelector('dt')?.textContent === 'Fill')?.querySelector('dd')?.textContent
  expect(fillValue()).toBe('#336699')
  const trigger = () => document.querySelector<HTMLButtonElement>('[data-testid="dev-color-format"]')!
  async function chooseFormat(value: string) {
    await act(async () => { trigger().click() })
    const option = document.querySelector<HTMLButtonElement>(`[role="listbox"][aria-label="Color format"] [data-value="${value}"]`)!
    await act(async () => { option.click() })
  }
  await chooseFormat('rgb')
  expect(fillValue()).toBe('rgba(51, 102, 153, 1)')
  await chooseFormat('hsl')
  expect(fillValue()).toBe('hsla(210, 50%, 40%, 1)')
  await chooseFormat('nscolor-objc')
  expect(fillValue()).toBe('[NSColor colorWithSRGBRed:0.2 green:0.4 blue:0.6 alpha:1]')
  await chooseFormat('nscolor-swift')
  expect(fillValue()).toBe('NSColor(srgbRed: 0.2, green: 0.4, blue: 0.6, alpha: 1)')
  await chooseFormat('uicolor-objc')
  expect(fillValue()).toBe('[UIColor colorWithRed:0.2 green:0.4 blue:0.6 alpha:1]')
  await chooseFormat('uicolor-swift')
  expect(fillValue()).toBe('UIColor(red: 0.2, green: 0.4, blue: 0.6, alpha: 1)')
  await act(async () => root?.unmount())
  root = undefined
  editor?.dispose()
  await mount(doc, [shape.id])
  expect(trigger().textContent).toContain('UIColor (Swift)')
  expect(fillValue()).toBe('UIColor(red: 0.2, green: 0.4, blue: 0.6, alpha: 1)')
})

test('#6040 Inspect exposes component library, main component jump, variants, and shared style sources', async () => {
  const doc = blank('Inspect sources')
  doc.schemaVersion = 26
  const system = emptySystem()
  system.libraries.lib = { name: 'Acme UI', version: 1, digest: 'digest', componentIds: [], nodeMap: {} }
  system.styles['lib/Body'] = { name: 'Body', kind: 'text', value: { fontSize: 14, color: '#111111' } }
  doc.designSystem = system
  const set = node('frame', 0, 0, 300, 100)
  set.componentSet = true
  const small = node('frame', 0, 0, 100, 40)
  small.name = 'Button Small'
  small.component = { variants: { Size: 'Small' }, properties: {} }
  setSketchNodeBinding(doc, small, 'sketchForeignLibraryID', 'lib')
  const large = node('frame', 120, 0, 100, 40)
  large.name = 'Button Large'
  large.component = { variants: { Size: 'Large' }, properties: {} }
  const instance = node('frame', 20, 140, 100, 40)
  instance.name = 'Instance'
  instance.instance = { componentId: small.id, overrides: {}, propertyValues: {} }
  const caption = node('text', 20, 200, 100, 24)
  caption.name = 'Caption'
  caption.text = 'Body copy'
  caption.styleRefs = { textStyle: 'lib/Body' }
  caption.sketchTextStyleOverridden = true
  set.children = [small.id, large.id]
  doc.nodes = { [set.id]: set, [small.id]: small, [large.id]: large, [instance.id]: instance, [caption.id]: caption }
  doc.pages[0].children = [set.id, instance.id, caption.id]
  await mount(doc, [instance.id])
  const source = document.querySelector<HTMLElement>('[data-testid="dev-component-source"]')!
  expect(source.textContent).toContain('Button Small')
  expect(source.textContent).toContain('Acme UI')
  const variants = document.querySelector<HTMLElement>('[data-testid="dev-variant-values"]')!
  expect(variants.textContent).toContain('Size: Small')
  expect(variants.textContent).toContain('Size: Large')
  await act(async () => document.querySelector<HTMLButtonElement>('[data-testid="dev-go-to-main"]')!.click())
  expect(editor?.state.selection).toEqual([small.id])
  await act(async () => root?.unmount())
  root = undefined
  editor?.dispose()
  await mount(doc, [caption.id])
  const style = document.querySelector<HTMLElement>('[data-testid="dev-shared-style"]')!
  expect(style.getAttribute('data-overridden')).toBe('true')
  expect(style.textContent).toContain('Acme UI/Body *')
  expect(style.querySelector('em')?.textContent).toContain('*')
})
