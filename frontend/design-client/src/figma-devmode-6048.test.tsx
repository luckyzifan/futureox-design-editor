// Mounted Dev Mode inspector/components with the real Editor/WASM and document codecs.
import { act, useSyncExternalStore } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { strFromU8, unzipSync } from 'fflate'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { DevInspector } from './DevInspector'
import { Editor } from './engine'
import { blank, defaultTextStyle, node, paint, uid, validateDocument, type DesignDocument } from './model'
import { interfacePreference } from './interface-preference'
import { encodeDocumentBinary, decodeDocumentBinary, encodeDocumentJsonFig } from './kernel/binfmt'
import { serializeDocumentJson } from './document-compact-json'
import { importFig } from './import-fig'
import { addDevMeasure, readDevMeasures } from './dev-measures'
import { changeMeasure } from './editor-mutation-policy'
import { VariablesPanel } from './VariablesPanel'
import { emptySystem } from './design-system'
import { installDom, installTestGlobals } from './test-dom'

let dom: ReturnType<typeof installDom>, root: Root, host: HTMLDivElement, editor: Editor
beforeEach(() => {
  dom = installDom(['window', 'document', 'navigator', 'HTMLElement', 'HTMLButtonElement', 'HTMLInputElement', 'HTMLTextAreaElement', 'HTMLSelectElement', 'Node', 'Event', 'MouseEvent', 'KeyboardEvent', 'FocusEvent', 'localStorage'])
  installTestGlobals({ IS_REACT_ACT_ENVIRONMENT: true })
  localStorage.clear(); interfacePreference.reset(); interfacePreference.set({ locale: 'en', uiMode: 'figma' })
  host = document.createElement('div'); document.body.append(host); root = createRoot(host)
})
afterEach(async () => {
  if (root) await act(async () => root.unmount())
  editor?.dispose(); interfacePreference.reset(); localStorage.clear()
  delete (window as unknown as { coreDesktop?: unknown }).coreDesktop
  host?.remove()
  dom.window.close(); vi.unstubAllGlobals(); vi.restoreAllMocks()
})
function mount(current: Editor, selection: string[]) {
  editor = current
  const render = (ids: string[]) => root.render(<Host editor={current} selection={ids} />)
  act(() => { render(selection) })
  return render
}
function Host({ editor: current, selection }: { editor: Editor; selection: string[] }) {
  const snap = useSyncExternalStore(current.subscribe, current.panelSnapshot)
  return <DevInspector editor={current} document={snap.doc} page={snap.page} selection={selection} locale="en" syntax="css" onSyntaxChange={() => {}} />
}

test('#6048 Dev Mode default font matches the design inspector and CSS focus excludes page boilerplate', async () => {
  const doc = blank('Dev font')
  const text = node('text', 0, 0, 200, 30)
  text.text = 'Hello Figma UI3'
  text.fontSize = 16
  text.textStyle = { ...defaultTextStyle(), weight: 600, lineHeight: 1.5 }
  text.fills = [paint('#ff0000')]
  doc.nodes[text.id] = text; doc.pages[0].children = [text.id]
  const ed = new Editor(doc); mount(ed, [text.id])
  const rows = [...host.querySelectorAll('dl > div')].map(row => [row.querySelector('dt')?.textContent, row.querySelector('dd')?.textContent])
  expect(rows).toContainEqual(['Font', 'Noto Sans SC'])
  expect(rows.some(([, value]) => value === 'Inter')).toBe(false)
  const css = host.querySelector('[data-testid="dev-generated-code"]')?.textContent ?? ''
  expect(css).toContain('font-family:"Noto Sans SC",sans-serif')
  expect(css).toContain('font-size:16px')
  expect(css).toContain('font-weight:600')
  expect(css).toContain('line-height:1.5')
  expect(css).toContain('color:#ff0000')
  expect(css).not.toContain('*{box-sizing')
  expect(css).not.toContain('html,body')
  expect(css).not.toContain('.design-scene')
})

test('#6048 zero annotations fold the composer until Add annotation is clicked', async () => {
  const doc = blank('Annotations')
  const rect = node('rectangle', 0, 0, 80, 40)
  doc.nodes[rect.id] = rect; doc.pages[0].children = [rect.id]
  const ed = new Editor(doc); mount(ed, [rect.id])
  expect(host.querySelector('.dev-annotations-empty')).not.toBeNull()
  expect(host.querySelector('[data-testid="dev-add-annotation"]')).not.toBeNull()
  expect(host.querySelector('[data-testid="dev-annotation-composer"]')).toBeNull()
  await act(async () => host.querySelector<HTMLButtonElement>('[data-testid="dev-add-annotation"]')!.click())
  expect(host.querySelector('.dev-annotations-empty')).toBeNull()
  expect(host.querySelector('[data-testid="dev-annotation-composer"]')).not.toBeNull()
  const addButtons = [...host.querySelectorAll('button')].filter(button => button.textContent === 'Add annotation')
  expect(addButtons).toHaveLength(1)
})

test('#6048 property rows and color swatches copy their exact value through the host clipboard', async () => {
  const doc = blank('Copy props')
  const rect = node('rectangle', 0, 0, 320, 40)
  rect.fills = [paint('#123456')]
  doc.nodes[rect.id] = rect; doc.pages[0].children = [rect.id]
  const writes: string[] = []
  const write = vi.fn(async (value: { text?: string }) => { writes.push(value.text ?? ''); return { status: 'ok' as const } })
  ;(window as unknown as { coreDesktop?: unknown }).coreDesktop = { version: 1, clipboard: { write } }
  const ed = new Editor(doc); mount(ed, [rect.id])
  const widthRow = [...host.querySelectorAll<HTMLElement>('[data-testid="dev-property-row"]')].find(row => row.querySelector('dt')?.textContent === 'Width')!
  await act(async () => widthRow.click())
  expect(writes.at(-1)).toBe('320')
  const swatch = [...host.querySelectorAll<HTMLButtonElement>('[data-testid="dev-color-swatch"]')].find(button => button.getAttribute('aria-label')?.includes('#123456'))!
  await act(async () => swatch.click())
  expect(writes.at(-1)).toBe('#123456')
  expect(host.querySelector('[data-testid="dev-copy-status"]')?.textContent).toBe('Copied')
})

test('#6048 Dev Mode auto-discovers icons and image assets inside the selected frame', async () => {
  const doc = blank('Assets')
  const frame = node('frame', 0, 0, 300, 200)
  const image = node('rectangle', 10, 10, 80, 80)
  image.name = 'Hero image'
  image.fills = [{ ...paint('#ffffff'), kind: 'image', image: 'data:image/png;base64,iVBORw0KGgo=' }]
  const icon = node('vector', 120, 20, 24, 24)
  icon.name = 'Arrow icon'
  icon.network = { vertices: [{ id: 'a', x: 0, y: 0 }, { id: 'b', x: 24, y: 12 }], edges: [{ id: 'e', from: 'a', to: 'b' }], fillRule: 'nonzero' }
  frame.children = [image.id, icon.id]
  doc.nodes = { [frame.id]: frame, [image.id]: image, [icon.id]: icon }
  doc.pages[0].children = [frame.id]
  const ed = new Editor(doc); mount(ed, [frame.id])
  const items = [...host.querySelectorAll<HTMLElement>('[data-testid="dev-auto-asset"]')]
  expect(items.map(item => [item.getAttribute('data-asset-kind'), item.textContent])).toEqual([
    ['image', expect.stringContaining('Hero image')],
    ['icon', expect.stringContaining('Arrow icon')],
  ])
  expect(host.querySelector('[data-testid="dev-assets"] h3')?.textContent).toBe('Assets')
})

test('#6048 measures persist through local binary and Futureox FIG metadata without changing artwork', () => {
  const doc = blank('Measures')
  const rect = node('rectangle', 20, 30, 100, 80)
  doc.nodes[rect.id] = rect; doc.pages[0].children = [rect.id]
  const ed = new Editor(doc)
  ed.setMutationRestriction('开发模式只能查看，不能修改文档', 'figma-dev')
  const measure = { id: uid(), pageId: doc.pages[0].id, from: { x: 120, y: 30 }, to: { x: 260, y: 110 } }
  const result = changeMeasure(ed, '添加测量线', draft => { addDevMeasure(draft, measure) })
  expect(result.status).toBe('committed')
  expect(readDevMeasures(ed.state.doc)).toEqual([measure])
  expect(ed.state.doc.nodes[rect.id]).toEqual(doc.nodes[rect.id])
  const reopenedBinary = validateDocument(decodeDocumentBinary(encodeDocumentBinary(ed.authoredDocument))) as DesignDocument
  expect(readDevMeasures(reopenedBinary)).toEqual([measure])
  const fig = encodeDocumentJsonFig(serializeDocumentJson(ed.authoredDocument)).bytes
  const meta = JSON.parse(strFromU8(unzipSync(fig)['meta.json']))
  expect(meta.futureox_dev_measures.items).toEqual([measure])
  const reopenedFig = validateDocument(importFig(fig).document) as DesignDocument
  expect(readDevMeasures(reopenedFig)).toEqual([measure])
})

test('#6048 Dev Mode read-only variables disable write entry points before a click can fail', async () => {
  const doc = blank('Read-only variables')
  const ed = new Editor(doc)
  ed.setMutationRestriction('开发模式只能查看，不能修改文档', 'figma-dev')
  editor = ed
  interfacePreference.set({ locale: 'zh-CN', uiMode: 'figma' })
  await act(async () => root.render(<VariablesPanel editor={ed} />))
  const create = host.querySelector<HTMLButtonElement>('[data-testid="variables-create-collection"]')!
  const emptyCreate = host.querySelector<HTMLButtonElement>('[data-testid="variables-empty-create"]')!
  const emptyImport = host.querySelector<HTMLButtonElement>('[data-testid="variables-empty-import"]')!
  expect(create.disabled).toBe(true)
  expect(emptyCreate.disabled).toBe(true)
  expect(emptyImport.disabled).toBe(true)
  expect(host.querySelector('[role="alert"]')).toBeNull()
  expect(Object.keys(ed.state.doc.designSystem?.collections ?? {})).toHaveLength(0)

  const fixture = blank('Read-only existing variables')
  fixture.schemaVersion = 4
  fixture.designSystem = emptySystem()
  fixture.designSystem.collections.theme = { name: 'Theme', modes: ['Light', 'Dark'], defaultMode: 'Light' }
  fixture.designSystem.variables.ink = { name: 'Ink', kind: 'color', collection: 'theme', values: { Light: '#000000', Dark: '#ffffff' } }
  ed.load(fixture)
  await act(async () => root.render(<VariablesPanel editor={ed} />))
  for (const selector of [
    'input[aria-label="重命名集合"]',
    'input[aria-label="新增模式名称"]',
    'input[aria-label="变量名称"]',
    'input[aria-label="Ink Light"]',
  ]) expect(host.querySelector<HTMLInputElement>(selector)?.disabled, selector).toBe(true)
  expect(host.querySelector<HTMLButtonElement>('[data-testid="variables-create-collection"]')?.disabled).toBe(true)
  const buttonTexts = ['扩展集合', '删除集合', '添加模式', '删除模式', '+ 颜色', '删除']
  for (const label of buttonTexts) {
    const button = [...host.querySelectorAll<HTMLButtonElement>('button')].find(candidate => candidate.textContent?.trim() === label)
    expect(button?.disabled, label).toBe(true)
  }
  expect(host.querySelector('[role="alert"]')).toBeNull()
  expect(ed.state.doc.designSystem?.variables.ink.values).toEqual({ Light: '#000000', Dark: '#ffffff' })
})
