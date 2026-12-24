// @vitest-environment jsdom
import { readFileSync } from 'node:fs'
import postcss from 'postcss'
import { act, useSyncExternalStore } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { DevInspector } from './DevInspector'
import { devBoxModel } from './dev-handoff'
import { Editor } from './engine'
import { copyDesignHtml, writeClipboardPlainText } from './html-handoff'
import { interfacePreference } from './interface-preference'
import { blank, defaultLayout, node, paint, stroke, type DesignDocument } from './model'
import { devUnitPreference } from './ruler-units'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let root: Root | undefined
let host: HTMLDivElement | undefined
let editor: Editor | undefined

beforeEach(() => {
  document.body.replaceChildren()
  localStorage.clear()
  interfacePreference.reset()
  interfacePreference.set({ locale: 'en', uiMode: 'figma' })
  devUnitPreference.reset()
})

afterEach(async () => {
  await act(async () => root?.unmount())
  root = undefined
  host?.remove()
  host = undefined
  editor?.dispose()
  editor = undefined
  delete (window as unknown as { coreDesktop?: unknown }).coreDesktop
  devUnitPreference.reset()
  interfacePreference.reset()
  localStorage.clear()
  document.body.replaceChildren()
  vi.restoreAllMocks()
})

function Host({ editor: current, syntax = 'css', onSyntaxChange }: {
  editor: Editor
  syntax?: 'css' | 'swiftui' | 'compose'
  onSyntaxChange?: (syntax: 'css' | 'swiftui' | 'compose') => void
}) {
  const snap = useSyncExternalStore(current.subscribe, current.panelSnapshot)
  return <DevInspector editor={current} document={snap.doc} page={snap.page} selection={snap.selection}
    locale="en" syntax={syntax} onSyntaxChange={onSyntaxChange} />
}

async function mount(current: Editor, syntax: 'css' | 'swiftui' | 'compose' = 'css') {
  editor = current
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
  await act(async () => {
    root!.render(<Host editor={current} syntax={syntax} onSyntaxChange={() => {}} />)
  })
  return host
}

function typeTextarea(area: HTMLTextAreaElement, value: string) {
  const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')?.set
  setter?.call(area, value)
  area.dispatchEvent(new Event('input', { bubbles: true }))
}

async function chooseOption(triggerSelector: string, value: string) {
  const trigger = document.querySelector<HTMLButtonElement>(triggerSelector)
  expect(trigger, triggerSelector).not.toBeNull()
  await act(async () => trigger!.click())
  const option = document.querySelector<HTMLButtonElement>(`[role="listbox"] [role="option"][data-value="${value}"]`)
  expect(option, value).not.toBeNull()
  await act(async () => option!.click())
}

function button(text: string): HTMLButtonElement {
  const found = [...document.querySelectorAll<HTMLButtonElement>('button')].find(item => item.textContent === text)
  expect(found, text).toBeTruthy()
  return found!
}

test('#4446 selection and status changes keep DevInspector local state while props converge', async () => {
  const appSource = readFileSync('src/App.tsx', 'utf8')
  expect(appSource).not.toMatch(/<DevInspector[^>]*\bkey=/)
  const doc = blank('Dev state')
  const first = node('frame', 0, 0, 120, 40)
  first.name = 'First'
  const second = node('frame', 0, 0, 240, 60)
  second.name = 'Second'
  doc.nodes = { [first.id]: first, [second.id]: second }
  doc.pages[0].children = [first.id, second.id]
  const current = new Editor(doc)
  current.select([first.id])
  const view = await mount(current)
  expect(view.querySelector('[data-testid="dev-generated-code"]')?.textContent).toContain('width:120px')

  await act(async () => view.querySelector<HTMLButtonElement>('[data-testid="dev-add-annotation"]')!.click())
  const draft = view.querySelector<HTMLTextAreaElement>('textarea[aria-label="Annotation text"]')
  expect(draft).not.toBeNull()
  await act(async () => { typeTextarea(draft!, 'Keep this draft') })
  expect(draft!.value).toBe('Keep this draft')

  await chooseOption('[data-testid="dev-code-lang"]', 'tailwind')
  const reactToggle = view.querySelector<HTMLInputElement>('[data-testid="dev-react-component-toggle"]')
  expect(reactToggle).not.toBeNull()
  await act(async () => reactToggle!.click())
  expect(reactToggle!.checked).toBe(true)
  await chooseOption('[data-testid="dev-code-unit"]', 'rem')
  await chooseOption('[data-testid="dev-code-scale"]', '2')
  await act(async () => button('Preview HTML').click())
  expect(view.querySelector('iframe')).not.toBeNull()

  await act(async () => { current.select([second.id]) })
  expect(view.querySelector<HTMLTextAreaElement>('textarea[aria-label="Annotation text"]')?.value).toBe('Keep this draft')
  expect(view.querySelector<HTMLInputElement>('[data-testid="dev-react-component-toggle"]')?.checked).toBe(true)
  expect(view.querySelector('[data-testid="dev-code-unit"]')?.textContent).toContain('rem')
  expect(view.querySelector('[data-testid="dev-code-scale"]')?.textContent).toContain('2x')
  expect(view.querySelector('iframe')).not.toBeNull()
  expect(view.querySelector('[data-testid="dev-generated-code"]')?.textContent).toContain('w-[30rem]')

  await act(async () => view.querySelector<HTMLButtonElement>('[data-testid="dev-status-completed"]')!.click())
  expect(current.state.doc.nodes[second.id].devStatus).toBe('completed')
  expect(view.querySelector<HTMLTextAreaElement>('textarea[aria-label="Annotation text"]')?.value).toBe('Keep this draft')
  expect(view.querySelector('[data-testid="dev-code-unit"]')?.textContent).toContain('rem')

  await act(async () => { current.select([]) })
  expect(view.querySelector<HTMLTextAreaElement>('textarea[aria-label="Annotation text"]')?.value).toBe('Keep this draft')
  await act(async () => { current.select([first.id]) })
  expect(view.querySelector<HTMLTextAreaElement>('textarea[aria-label="Annotation text"]')?.value).toBe('Keep this draft')
  expect(view.querySelector<HTMLInputElement>('[data-testid="dev-react-component-toggle"]')?.checked).toBe(true)
})

test('#4446 annotation property labels keep checkbox and text together', async () => {
  const doc = blank('Labels')
  const rect = node('rectangle', 0, 0, 80, 40)
  doc.nodes[rect.id] = rect
  doc.pages[0].children = [rect.id]
  const current = new Editor(doc)
  current.select([rect.id])
  const view = await mount(current)
  await act(async () => view.querySelector<HTMLButtonElement>('[data-testid="dev-add-annotation"]')!.click())
  const labels = [...view.querySelectorAll<HTMLLabelElement>('.annotation-pin-selector label')]
  expect(labels.length).toBeGreaterThan(0)
  for (const label of labels) expect(label.style.whiteSpace).toBe('nowrap')
  const css = postcss.parse(readFileSync('src/chrome-polish.css', 'utf8'))
  let nowrap = false
  css.walkRules(rule => {
    if (!rule.selectors.includes('.annotation-pin-selector label')) return
    rule.walkDecls('white-space', decl => { nowrap = decl.value === 'nowrap' })
  })
  expect(nowrap).toBe(true)
})

test('#4446 pinned annotation properties keep scaled frame units exact', async () => {
  const doc = blank('Scaled annotation')
  doc.schemaVersion = 10
  const group = node('group', 0, 0, 200, 200)
  group.transform = [1.2, 0.3, -0.1, 2.5, 40, 50]
  const frame = node('frame', 0, 0, 120, 60)
  frame.name = 'Scaled Card'
  frame.radii = [10, 10, 10, 10]
  frame.layout = { ...defaultLayout(), mode: 'vertical', gap: 8, padding: [4, 4, 4, 4] }
  frame.fills = [paint('#ffffff')]
  frame.strokes = [stroke('#000000', 2)]
  group.children = [frame.id]
  doc.nodes = { [group.id]: group, [frame.id]: frame }
  doc.pages[0].children = [group.id]
  doc.reviews = [{
    id: 'annotation-scaled', pageId: doc.pages[0].id, nodeId: frame.id,
    position: { x: 0, y: 0 }, kind: 'annotation', resolved: false,
    pinnedProperties: ['width', 'height', 'cornerRadius', 'gap', 'strokes', 'fills', 'opacity'],
    messages: [{ id: 'message-scaled', author: 'Designer', text: 'Check scaled values', createdAt: 1 }],
  }]
  const current = new Editor(doc)
  current.select([frame.id])
  const view = await mount(current)
  const pinned = view.querySelector<HTMLElement>('[data-testid="annotation-pinned-properties"]')
  if (!pinned) throw new Error('pinned properties missing')
  const chips = [...pinned.querySelectorAll('.annotation-property-chip')].map(chip => chip.textContent)
  expect(chips).toEqual([
    'width: 148.432px',
    'height: 150.12px',
    'cornerRadius: 25.184px',
    'gap: 20.016px',
    'strokes: 5.037px',
    'fills: #ffffff',
    'opacity: 100%',
  ])
})

test('#4446 DevInspector shows Figma blur, Grid gap, and no ghost border from hidden strokes', async () => {
  const doc = blank('Inspector properties')
  doc.schemaVersion = 38
  const frame = node('frame', 0, 0, 200, 120)
  frame.name = 'Grid Card'
  frame.layout = { ...defaultLayout(), mode: 'grid', gap: 8, lineGap: 12, padding: [4, 4, 4, 4] }
  frame.fills = [paint('#ffffff')]
  frame.strokes = [{ ...stroke('#000000', 4), visible: false }]
  frame.strokeWeights = [4, 4, 4, 4]
  frame.effects = [{
    id: 'blur-layer', kind: 'blur', visible: true, radius: 8, x: 0, y: 0, spread: 0,
    color: '#172033', opacity: 0.25, amount: 0.65,
  }]
  doc.nodes[frame.id] = frame
  doc.pages[0].children = [frame.id]
  expect(devBoxModel(frame)).toMatchObject({ border: 0, gap: 8 })
  const current = new Editor(doc)
  current.select([frame.id])
  const view = await mount(current)
  expect(view.textContent).toContain('Layer blur')
  const boxModel = view.querySelector<HTMLElement>('[data-testid="dev-box-model"]')
  expect(boxModel?.getAttribute('data-border')).toBe('0')
  expect(boxModel?.getAttribute('data-gap')).toBe('8')
  expect(boxModel?.textContent).toContain('Gap 8')
  expect(view.textContent).not.toContain('Border 4')
  const rows = [...view.querySelectorAll('dl > div')].map(row => [row.querySelector('dt')?.textContent, row.querySelector('dd')?.textContent])
  expect(rows).toContainEqual(['Gap', '8'])
})

test('#4445 Generate CSS and SCSS keep star/vector paint and SCSS follows Dev Mode units', async () => {
  const doc = blank('Paint preservation')
  const star = node('star', 0, 0, 80, 80)
  star.name = 'Star'
  star.fills = [paint('#ff0000')]
  star.strokes = [stroke('#0000ff', 2)]
  doc.nodes[star.id] = star
  doc.pages[0].children = [star.id]
  const current = new Editor(doc)
  current.select([star.id])
  const view = await mount(current)

  await act(async () => view.querySelector<HTMLButtonElement>('[data-testid="dev-generate-code"]')!.click())
  const generatedCss = view.querySelector('[data-testid="dev-generated-code"]')?.textContent ?? ''
  expect(generatedCss).toContain('background-color:#ff0000')
  expect(generatedCss).toContain('outline:1px solid #0000ff')
  expect(generatedCss).toContain('border:1px solid #0000ff')

  await chooseOption('[data-testid="dev-code-lang"]', 'scss')
  await chooseOption('[data-testid="dev-code-unit"]', 'rem')
  const scss = view.querySelector('[data-testid="dev-generated-code"]')?.textContent ?? ''
  expect(scss).toContain('background-color:#ff0000')
  expect(scss).toContain('#0000ff')
  expect(scss).toContain('rem')
  expect(scss).not.toContain('80px')
})

test('#4445 CSS and Tailwind generation selected with dp stays valid CSS', async () => {
  const doc = blank('CSS dp')
  const frame = node('frame', 0, 0, 40, 40)
  frame.layout = { ...defaultLayout(), mode: 'vertical', gap: 8, lineGap: 8, padding: [16, 16, 16, 16] }
  doc.nodes[frame.id] = frame
  doc.pages[0].children = [frame.id]
  const current = new Editor(doc)
  current.select([frame.id])
  const view = await mount(current)
  await chooseOption('[data-testid="dev-code-lang"]', 'tailwind')
  await chooseOption('[data-testid="dev-code-unit"]', 'dp')
  await act(async () => view.querySelector<HTMLButtonElement>('[data-testid="dev-generate-code"]')!.click())
  const generated = view.querySelector('[data-testid="dev-generated-code"]')?.textContent ?? ''
  expect(generated).not.toContain('.dp')
  expect(generated).toContain('h-10')
  expect(generated).toContain('gap-2')
  expect(generated).toContain('p-4')
})

test('#5825 annotation and reply textareas save the final IME composition character', async () => {
  const doc = blank('IME annotations')
  const rect = node('rectangle', 0, 0, 80, 40)
  doc.nodes[rect.id] = rect
  doc.pages[0].children = [rect.id]
  const current = new Editor(doc)
  current.select([rect.id])
  const view = await mount(current)
  await act(async () => view.querySelector<HTMLButtonElement>('[data-testid="dev-add-annotation"]')!.click())
  const area = view.querySelector<HTMLTextAreaElement>('textarea[aria-label="Annotation text"]')!
  await act(async () => {
    typeTextarea(area, '测试标')
    const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')?.set
    setter?.call(area, '测试标注')
    area.dispatchEvent(new Event('compositionend', { bubbles: true }))
  })
  const addAnnotation = view.querySelector<HTMLButtonElement>('.dev-annotation-composer button[type="submit"]')!
  await act(async () => addAnnotation.click())
  expect(current.state.doc.reviews?.[0]?.messages[0]?.text).toBe('测试标注')

  const replyButton = [...view.querySelectorAll<HTMLButtonElement>('button')].find(item => item.textContent === 'Reply')!
  await act(async () => replyButton.click())
  const reply = view.querySelector<HTMLTextAreaElement>('textarea[aria-label="Reply to annotation"]')!
  await act(async () => {
    typeTextarea(reply, '回复标')
    const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')?.set
    setter?.call(reply, '回复标注')
    reply.dispatchEvent(new Event('compositionend', { bubbles: true }))
  })
  await act(async () => button('Save reply').click())
  expect(current.state.doc.reviews?.[0]?.messages.at(-1)?.text).toBe('回复标注')
})

test('#5908 DevInspector HTML and SCSS previews keep SVG paint without duplicate box background or border', async () => {
  const doc = blank('Preview paint')
  const star = node('star', 0, 0, 80, 80)
  star.name = 'Star'
  star.fills = [paint('#ff0000')]
  star.strokes = [stroke('#0000ff', 2)]
  doc.nodes[star.id] = star
  doc.pages[0].children = [star.id]
  const current = new Editor(doc)
  current.select([star.id])
  const view = await mount(current)
  await chooseOption('[data-testid="dev-code-lang"]', 'html')
  await act(async () => button('Preview HTML').click())
  const htmlPreview = view.querySelector('iframe')?.getAttribute('srcdoc') ?? ''
  const htmlCode = view.querySelector('[data-testid="dev-generated-code"]')?.textContent ?? ''
  expect(htmlPreview).toContain('<svg')
  expect(htmlCode).toContain('<svg')
  expect(htmlPreview).not.toContain('background-color:#ff0000')
  expect(htmlPreview).not.toContain('border:1px solid #0000ff')
  expect(htmlCode).not.toContain('background-color:#ff0000')
  expect(htmlCode).not.toContain('border:1px solid #0000ff')

  await chooseOption('[data-testid="dev-code-lang"]', 'scss')
  const scssPreview = view.querySelector('iframe')?.getAttribute('srcdoc') ?? ''
  expect(scssPreview).toContain('<svg')
  expect(scssPreview).not.toContain('background-color:#ff0000')
  expect(scssPreview).not.toContain('border:1px solid #0000ff')
})

test('#4446 desktop clipboard failure is reported instead of copied success', async () => {
  const doc = blank('Clipboard')
  const rect = node('rectangle', 0, 0, 40, 40)
  doc.nodes[rect.id] = rect
  doc.pages[0].children = [rect.id]
  ;(window as unknown as { coreDesktop: unknown }).coreDesktop = {
    version: 1,
    clipboard: { write: async () => ({ status: 'error', code: 'CLIPBOARD_DENIED', message: 'denied' }) },
  }
  await expect(writeClipboardPlainText('hello')).rejects.toThrow('denied')
  await expect(copyDesignHtml(doc, { pageId: doc.pages[0].id, nodeIds: [rect.id] })).rejects.toThrow('denied')
  ;(window as unknown as { coreDesktop: unknown }).coreDesktop = {
    version: 1,
    clipboard: { write: async () => ({ status: 'cancelled' }) },
  }
  await expect(writeClipboardPlainText('hello')).rejects.toThrow('复制已取消')
})
