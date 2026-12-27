// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { installDom, installTestGlobals } from './test-dom'
import { blank, defaultLayout, effect, node, paint, type DesignDocument } from './model'
import { Editor } from './engine'
import { exportDesignCode } from './automation/export'
import {
  applyPreviewLayoutEdit,
  applyPreviewPromptEdit,
  applyPreviewStyleEdit,
  applyPreviewTextEdit,
  codePreviewSourceFromDesignCode,
  CODE_PREVIEW_CHANNEL,
  collectPreviewComponentNames,
  parsePreviewBridgeMessage,
  sandboxedInteractivePreview,
  snapshotFromPreviewSource,
  swapPreviewElementComponent,
  type CodePreviewSource,
  type PreviewLayerSnapshot,
} from './code-preview-source'
import {
  pastePreviewDesignLayers,
  previewSnapshotToDocument,
} from './preview-design-layers'
import { saveCodeConnectMapping, listCodeConnectMappings } from './code-connect'
import { registerCodePreviewSession } from './code-preview-session'
import { canvasMenuItems } from './canvas-menu-model'
import { commandSearchEntries, filterCommandSearch } from './command-search'
import { dispatchEditorCommand } from './editor-commands'
import { InteractiveCodePreview } from './InteractiveCodePreview'
import { AutomationDialog } from './AutomationPanel'
import { interfacePreference } from './interface-preference'

const PNG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg=='

let dom: ReturnType<typeof installDom>
let root: Root | undefined
let editor: Editor | undefined

beforeEach(() => {
  dom = installDom([
    'window', 'document', 'navigator', 'HTMLElement', 'HTMLInputElement', 'HTMLSelectElement',
    'HTMLTextAreaElement', 'HTMLButtonElement', 'HTMLIFrameElement', 'Node', 'Element',
    'Event', 'MouseEvent', 'KeyboardEvent', 'MessageEvent', 'CustomEvent',
  ])
  installTestGlobals({ IS_REACT_ACT_ENVIRONMENT: true })
  document.body.innerHTML = ''
})

afterEach(async () => {
  if (root) {
    await act(async () => root?.unmount())
    root = undefined
  }
  editor?.dispose()
  editor = undefined
  interfacePreference.reset()
  vi.unstubAllGlobals()
  dom.window.close()
})

function sampleDocument(): DesignDocument {
  const doc = blank('Preview doc')
  doc.schemaVersion = 38
  const stack = node('frame', 0, 0, 320, 160)
  stack.name = 'Stack'
  stack.layout = { ...defaultLayout(), mode: 'vertical', gap: 12, padding: [16, 16, 16, 16] }
  const headline = node('text', 16, 16, 280, 28)
  headline.name = 'Headline'
  headline.text = 'Hello 5865'
  headline.fontSize = 24
  headline.fills = [paint('#0f172a')]
  const button = node('frame', 16, 56, 160, 44)
  button.name = 'Button'
  button.fills = [paint('#2563eb')]
  button.radii = [12, 12, 12, 12]
  button.component = { variants: {}, properties: {} }
  const label = node('text', 16, 12, 120, 20)
  label.name = 'Button label'
  label.text = 'Continue'
  label.fills = [paint('#ffffff')]
  button.children = [label.id]
  const vector = node('vector', 16, 112, 48, 32)
  vector.name = 'Arrow'
  vector.network = {
    vertices: [{ id: 'v1', x: 0, y: 0 }, { id: 'v2', x: 48, y: 16 }, { id: 'v3', x: 0, y: 32 }],
    edges: [{ id: 'e1', from: 'v1', to: 'v2' }, { id: 'e2', from: 'v2', to: 'v3' }, { id: 'e3', from: 'v3', to: 'v1' }],
    fillRule: 'nonzero',
  }
  vector.fills = [paint('#f59e0b')]
  vector.effects = [{ ...effect('shadow'), id: 'fx', color: '#000000', opacity: 0.25, x: 0, y: 8, radius: 24, spread: 0 }]
  stack.children = [headline.id, button.id, vector.id]
  doc.nodes = { [stack.id]: stack, [headline.id]: headline, [button.id]: button, [label.id]: label, [vector.id]: vector }
  doc.pages[0].children = [stack.id]
  return doc
}

function snapshotFixture(): PreviewLayerSnapshot {
  return {
    width: 360,
    height: 240,
    background: '#f8fafc',
    root: {
      tag: 'body',
      rect: { x: 0, y: 0, width: 360, height: 240 },
      style: { display: 'block', 'background-color': '#f8fafc' },
      children: [
        {
          tag: 'div',
          name: 'Card',
          rect: { x: 20, y: 20, width: 320, height: 200 },
          style: {
            display: 'flex',
            'flex-direction': 'column',
            'row-gap': '12px',
            gap: '12px',
            'padding-top': '16px',
            'padding-right': '16px',
            'padding-bottom': '16px',
            'padding-left': '16px',
            'background-color': '#2563eb',
            'border-radius': '12px',
            'box-shadow': 'rgba(0, 0, 0, 0.25) 0px 8px 24px 0px',
          },
          children: [
            {
              tag: 'span',
              name: 'Title',
              rect: { x: 36, y: 36, width: 200, height: 24 },
              style: { color: '#ffffff', 'font-size': '16px', 'font-weight': '700', 'line-height': '24px', 'font-family': 'Inter' },
              ownText: 'Preview title',
              children: [],
            },
            {
              tag: 'div',
              name: 'Button',
              component: 'Button',
              rect: { x: 36, y: 72, width: 120, height: 40 },
              style: { display: 'flex', 'align-items': 'center', 'background-color': '#2563eb' },
              children: [],
            },
            {
              tag: 'svg',
              name: 'Icon',
              rect: { x: 36, y: 128, width: 32, height: 32 },
              style: {},
              paths: [{ d: 'M0 0 L32 16 L0 32 Z', fill: '#f59e0b' }],
              children: [],
            },
            {
              tag: 'img',
              name: 'Thumb',
              rect: { x: 220, y: 36, width: 80, height: 60 },
              style: {},
              image: PNG,
              children: [],
            },
          ],
        },
      ],
    },
  }
}

function targetDocWithResources() {
  const doc = blank('Destination')
  doc.schemaVersion = 38
  doc.designSystem = {
    collections: { c1: { name: 'Tokens', modes: ['Light'], defaultMode: 'Light' } },
    variables: {
      brand: { name: 'brand/primary', collection: 'c1', kind: 'color', values: { Light: '#2563eb' } },
      space: { name: 'spacing/base', collection: 'c1', kind: 'number', values: { Light: 12 } },
      padding: { name: 'spacing/card', collection: 'c1', kind: 'number', values: { Light: 16 } },
    },
    activeModes: { c1: 'Light' },
    styles: {},
    libraries: {},
  }
  const component = node('frame', 0, 0, 120, 40)
  component.name = 'Button'
  component.component = { variants: {}, properties: {} }
  const label = node('text', 12, 8, 90, 20)
  label.name = 'Label'
  label.text = 'Button'
  component.children = [label.id]
  doc.nodes = { [component.id]: component, [label.id]: label }
  doc.pages[0].children = [component.id]
  return { doc, component }
}

describe('#5865 interactive code preview point and edit', () => {
  it('edits preview text, styles, layout and components in HTML source while staying sandboxed', () => {
    const doc = sampleDocument()
    const source = codePreviewSourceFromDesignCode(exportDesignCode(doc))
    const headline = Object.values(doc.nodes).find((entry) => entry.name === 'Headline')
    expect(headline).toBeDefined()
    if (!headline) return
    const target = { nodeId: headline.id }
    const textEdited = applyPreviewTextEdit(source, target, 'Updated 5865')
    expect(textEdited.html).toContain('Updated 5865')
    expect(textEdited.html).not.toContain('Hello 5865')
    let next = applyPreviewStyleEdit(textEdited, target, 'font-size', '28px')
    next = applyPreviewStyleEdit(next, target, 'color', '#dc2626')
    next = applyPreviewStyleEdit(next, target, 'padding', '12px 16px')
    next = applyPreviewStyleEdit(next, target, 'border-radius', '10px')
    next = applyPreviewLayoutEdit(next, target, { display: 'flex', direction: 'column', gap: '8px' })
    expect(next.html).toContain('font-size:28px')
    expect(next.html).toContain('color:#dc2626')
    expect(next.html).toContain('border-radius:10px')
    expect(next.html).toContain('flex-direction:column')
    expect(() => applyPreviewStyleEdit(next, target, 'color', 'url(https://evil.example/x)')).toThrow()
    expect(() => applyPreviewStyleEdit(next, target, 'color', '#fff;position:fixed')).toThrow()

    const preview = sandboxedInteractivePreview(next)
    expect(preview.sandbox).toBe('allow-scripts')
    expect(preview.srcDoc).toContain("default-src 'none'")
    expect(preview.srcDoc).toContain("script-src 'sha256-")
    expect(preview.srcDoc).toContain(CODE_PREVIEW_CHANNEL)
    expect(preview.srcDoc).toContain('Updated 5865')
    expect(() => sandboxedInteractivePreview({ html: '<div><script>alert(1)</script></div>', css: '' })).toThrow(/Scripts are not allowed/)
    expect(() => sandboxedInteractivePreview({ html: '<div onclick="alert(1)"></div>', css: '' })).toThrow(/Inline event handlers/)
  })

  it('interprets bounded local point-and-edit prompts and fails closed otherwise', () => {
    const doc = sampleDocument()
    const source = codePreviewSourceFromDesignCode(exportDesignCode(doc))
    const headline = Object.values(doc.nodes).find((entry) => entry.name === 'Headline')
    if (!headline) return
    const target = { nodeId: headline.id }
    const textResult = applyPreviewPromptEdit(source, target, '把文字改成 你好 5865')
    expect(textResult.ok).toBe(true)
    if (!textResult.ok) return
    expect(textResult.source.html).toContain('你好 5865')
    const styleResult = applyPreviewPromptEdit(textResult.source, target, '背景改为 #ff0000，字号 24px，圆角 12px，间距 8px')
    expect(styleResult.ok).toBe(true)
    if (!styleResult.ok) return
    expect(styleResult.source.html).toContain('background-color:#ff0000')
    expect(styleResult.source.html).toContain('font-size:24px')
    expect(styleResult.source.html).toContain('border-radius:12px')
    expect(styleResult.source.html).toContain('gap:8px')
    const layoutResult = applyPreviewPromptEdit(styleResult.source, target, '改为横向排列')
    expect(layoutResult.ok).toBe(true)
    if (layoutResult.ok) expect(layoutResult.source.html).toContain('flex-direction:row')
    const unsupported = applyPreviewPromptEdit(styleResult.source, target, '请帮我优化整体氛围')
    expect(unsupported).toEqual(expect.objectContaining({ ok: false, code: 'unsupported_prompt' }))
  })

  it('swaps component markup from the preview source and lists local preview components', () => {
    const source: CodePreviewSource = {
      html: '<!doctype html><html><body><div data-node-id="n1" data-component="Button">Button A</div><div data-node-id="n2" data-component="Card">Card content</div></body></html>',
      css: '',
    }
    expect(collectPreviewComponentNames(source)).toEqual(['Button', 'Card'])
    const swapped = swapPreviewElementComponent(source, { nodeId: 'n1' }, 'Card')
    expect(swapped.html).toContain('data-component="Card"')
    expect(swapped.html).toContain('Card content')
    expect(swapped.html).not.toContain('Button A')
    expect(() => swapPreviewElementComponent(source, { nodeId: 'n1' }, 'Missing')).toThrow(/No component/)
  })

  it('derives a deterministic snapshot from exported HTML/CSS and converts it to native editable layers', () => {
    const doc = sampleDocument()
    const source = codePreviewSourceFromDesignCode(exportDesignCode(doc))
    const snapshot = snapshotFromPreviewSource(source)
    expect(snapshot.width).toBeGreaterThan(0)
    const converted = previewSnapshotToDocument(snapshot, { name: 'Converted preview' })
    expect(converted.document.name).toBe('Converted preview')
    expect(converted.layerCount).toBeGreaterThan(4)
    expect(converted.autoLayoutCount).toBeGreaterThanOrEqual(1)
    expect(converted.textCount).toBeGreaterThanOrEqual(2)
    expect(converted.vectorCount).toBeGreaterThanOrEqual(1)
    expect(converted.shadowCount).toBeGreaterThanOrEqual(1)
    const nodes = Object.values(converted.document.nodes)
    expect(nodes.some((entry) => entry.kind === 'frame' && entry.layout?.mode === 'vertical')).toBe(true)
    expect(nodes.some((entry) => entry.kind === 'text' && entry.text === 'Hello 5865')).toBe(true)
    expect(nodes.some((entry) => entry.kind === 'vector' && entry.network !== undefined)).toBe(true)
    expect(nodes.some((entry) => entry.effects.some((effect) => effect.kind === 'shadow'))).toBe(true)
  })

  it('pastes preview state with auto layout, text, vectors, shadows, variable bindings and Code Connect instances in one undo', () => {
    const { doc, component } = targetDocWithResources()
    const saved = saveCodeConnectMapping(doc, {
      nodeId: component.id,
      label: 'React',
      componentName: 'Button',
      source: 'export function Button() {}',
    })
    expect(saved.ok).toBe(true)
    expect(listCodeConnectMappings(doc.id).length).toBe(1)
    editor = new Editor(doc)
    const before = editor.authoredDocument
    const report = pastePreviewDesignLayers(editor, snapshotFixture(), { name: 'Preview paste', locale: 'en' })
    expect(report.layerCount).toBeGreaterThan(3)
    expect(report.autoLayoutCount).toBeGreaterThanOrEqual(1)
    expect(report.textCount).toBeGreaterThanOrEqual(1)
    expect(report.vectorCount).toBeGreaterThanOrEqual(1)
    expect(report.shadowCount).toBeGreaterThanOrEqual(1)
    expect(report.boundVariables).toBeGreaterThanOrEqual(1)
    expect(report.codeConnectInstances).toEqual(['Button'])
    const after = editor.authoredDocument
    const created = Object.values(after.nodes).filter((entry) => !before.nodes[entry.id])
    expect(created.some((entry) => entry.instance?.componentId === component.id)).toBe(true)
    expect(created.some((entry) => entry.kind === 'vector' && entry.network !== undefined)).toBe(true)
    expect(created.some((entry) => entry.kind === 'text' && entry.text === 'Preview title')).toBe(true)
    expect(created.some((entry) => entry.layout?.mode === 'vertical')).toBe(true)
    expect(created.some((entry) => entry.effects.some((effect) => effect.kind === 'shadow'))).toBe(true)
    expect(created.some((entry) => entry.bindings?.brand !== undefined || Object.values(entry.bindings ?? {}).includes('brand'))).toBe(true)
    expect(created.some((entry) => Object.values(entry.bindings ?? {}).includes('space'))).toBe(true)
    expect(created.some((entry) => entry.fills.some((fill) => fill.kind === 'image'))).toBe(true)

    editor.undo()
    expect(editor.authoredDocument).toEqual(before)
  })

  it('exposes Copy as Design Layers in the canvas menu and command search only while a preview session is active', async () => {
    const doc = blank('Canvas action')
    doc.schemaVersion = 38
    editor = new Editor(doc)
    interfacePreference.set({ uiMode: 'figma', locale: 'en' })
    expect(canvasMenuItems(editor).some((item) => item.command === 'copy-as-design-layers')).toBe(false)
    const inactive = commandSearchEntries(editor, { profile: 'figma-like', platform: 'mac', desktop: true, uiMode: 'figma' }, 'en')
    const inactiveRow = filterCommandSearch(inactive, 'Copy as Design Layers')[0]
    expect(inactiveRow?.id).toBe('copy-as-design-layers')
    expect(inactiveRow?.disabled).toBe(true)

    const snapshot = snapshotFixture()
    const unregister = registerCodePreviewSession(editor, {
      getSource: () => ({ html: '<main></main>', css: '' }),
      getSnapshot: () => snapshot,
      copyAsDesignLayers: () => pastePreviewDesignLayers(editor as Editor, snapshot, { locale: 'en' }),
    })
    expect(canvasMenuItems(editor).some((item) => item.command === 'copy-as-design-layers')).toBe(true)
    const activeRow = filterCommandSearch(commandSearchEntries(editor, { profile: 'figma-like', platform: 'mac', desktop: true, uiMode: 'figma' }, 'en'), 'Copy as Design Layers')[0]
    expect(activeRow?.id).toBe('copy-as-design-layers')
    expect(activeRow?.disabled).toBe(false)
    await dispatchEditorCommand(editor, 'copy-as-design-layers')
    expect(Object.values(editor.authoredDocument.nodes).some((entry) => entry.kind === 'text' && entry.text === 'Preview title')).toBe(true)
    unregister()
    expect(canvasMenuItems(editor).some((item) => item.command === 'copy-as-design-layers')).toBe(false)
  })

  it('renders a sandboxed Point and edit panel and copies the current preview state to canvas', async () => {
    const activeEditor = new Editor(sampleDocument())
    editor = activeEditor
    const source = codePreviewSourceFromDesignCode(exportDesignCode(activeEditor.state.doc))
    const container = document.createElement('div')
    document.body.appendChild(container)
    root = createRoot(container)
    await act(async () => {
      root?.render(<InteractiveCodePreview editor={activeEditor} initialSource={source} initialName="UI preview" locale="zh-CN" />)
    })
    const frame = container.querySelector<HTMLIFrameElement>('iframe')
    expect(frame?.getAttribute('sandbox')).toBe('allow-scripts')
    expect(frame?.srcdoc).toContain("default-src 'none'")
    const htmlEditor = [...container.querySelectorAll<HTMLTextAreaElement>('textarea')].find((area) => area.getAttribute('aria-label') === 'HTML 源码')
    expect(htmlEditor).toBeTruthy()
    if (htmlEditor) {
      await act(async () => {
        const setter = Object.getOwnPropertyDescriptor(dom.window.HTMLTextAreaElement.prototype, 'value')?.set
        setter?.call(htmlEditor, htmlEditor.value.replace('Hello 5865', 'Edited in source'))
        htmlEditor.dispatchEvent(new dom.window.Event('input', { bubbles: true }))
        htmlEditor.dispatchEvent(new dom.window.Event('change', { bubbles: true }))
      })
      await vi.waitFor(() => expect(container.querySelector<HTMLIFrameElement>('iframe')?.srcdoc).toContain('Edited in source'))
    }
    const countBefore = Object.keys(activeEditor.state.doc.nodes).length
    const copyButton = container.querySelector<HTMLButtonElement>('[data-testid="copy-as-design-layers"]')
    expect(copyButton).toBeTruthy()
    await act(async () => {
      copyButton?.click()
      await Promise.resolve()
    })
    await vi.waitFor(() => expect(Object.keys(activeEditor.state.doc.nodes).length).toBeGreaterThan(countBefore))
    expect(container.querySelector('[role="status"]')?.textContent).toContain('已粘贴')
    activeEditor.undo()
    expect(Object.keys(activeEditor.state.doc.nodes).length).toBe(countBefore)
  })

  it('shows the point-and-edit toolbar from a validated preview selection and edits text, style, prompt and component', async () => {
    const doc = sampleDocument()
    editor = new Editor(doc)
    const result = exportDesignCode(editor.state.doc)
    const headline = Object.values(editor.state.doc.nodes).find((entry) => entry.name === 'Headline')
    if (!headline) return
    const source = codePreviewSourceFromDesignCode(result)
    const container = document.createElement('div')
    document.body.appendChild(container)
    root = createRoot(container)
    await act(async () => {
      root?.render(<InteractiveCodePreview editor={editor} initialSource={source} initialName="Point edit" locale="zh-CN" />)
    })
    const frame = container.querySelector<HTMLIFrameElement>('iframe')
    const contentWindow = frame?.contentWindow
    expect(contentWindow).toBeTruthy()
    const selectionPayload = {
      channel: CODE_PREVIEW_CHANNEL,
      version: 1,
      type: 'select',
      selection: {
        tag: 'div',
        nodeId: headline.id,
        elementId: result.nodeIdMap[headline.id]?.elementId ?? '',
        path: [0, 0, 0, 0],
        name: 'Headline',
        component: '',
        layout: '',
        text: 'Hello 5865',
        rect: { x: 16, y: 16, width: 280, height: 28 },
        style: { 'font-size': '24px', color: '#0f172a' },
      },
    }
    await act(async () => {
      window.dispatchEvent(new dom.window.MessageEvent('message', { data: selectionPayload, source: contentWindow }))
    })
    expect(container.querySelector('[data-testid="point-and-edit-toolbar"]')).toBeTruthy()
    const textInput = container.querySelector<HTMLInputElement>('input[aria-label="文字"]')
    expect(textInput).toBeTruthy()
    await act(async () => {
      const setter = Object.getOwnPropertyDescriptor(dom.window.HTMLInputElement.prototype, 'value')?.set
      setter?.call(textInput, 'Point edited')
      textInput?.dispatchEvent(new dom.window.Event('input', { bubbles: true }))
      textInput?.dispatchEvent(new dom.window.Event('change', { bubbles: true }))
    })
    await vi.waitFor(() => expect(container.querySelector<HTMLIFrameElement>('iframe')?.srcdoc).toContain('Point edited'))
    const promptInput = container.querySelector<HTMLInputElement>('input[aria-label="局部修改提示"]')
    expect(promptInput).toBeTruthy()
    await act(async () => {
      const setter = Object.getOwnPropertyDescriptor(dom.window.HTMLInputElement.prototype, 'value')?.set
      setter?.call(promptInput, '背景改为 #ff0000')
      promptInput?.dispatchEvent(new dom.window.Event('input', { bubbles: true }))
      promptInput?.dispatchEvent(new dom.window.Event('change', { bubbles: true }))
    })
    const applyPrompt = container.querySelector<HTMLButtonElement>('button[aria-label="应用提示"]')
    await act(async () => applyPrompt?.click())
    await vi.waitFor(() => expect(container.querySelector<HTMLIFrameElement>('iframe')?.srcdoc).toContain('background-color:#ff0000'))
    expect(container.querySelectorAll('select')).toHaveLength(0)
    const componentTrigger = container.querySelector<HTMLButtonElement>('button[role="combobox"][aria-label="替换组件"]')
    expect(componentTrigger).toBeTruthy()
    if (componentTrigger) {
      await act(async () => {
        componentTrigger.click()
      })
      const buttonOption = document.body.querySelector<HTMLButtonElement>('[role="listbox"][aria-label="替换组件"] [role="option"][data-value="Button"]')
      expect(buttonOption).toBeTruthy()
      await act(async () => {
        buttonOption?.click()
      })
      await vi.waitFor(() => expect(container.querySelector<HTMLTextAreaElement>('textarea[aria-label="HTML 源码"]')?.value).toContain('Continue'))
    }
  })

  it('opens the interactive preview from the automation dialog while keeping the static isolated preview', async () => {
    const activeEditor = new Editor(sampleDocument())
    editor = activeEditor
    const container = document.createElement('div')
    document.body.appendChild(container)
    root = createRoot(container)
    await act(async () => {
      root?.render(<AutomationDialog editor={activeEditor} desktop={undefined} onClose={() => {}} />)
    })
    const previewButton = [...document.body.querySelectorAll<HTMLButtonElement>('button')].find((button) => button.textContent === '预览 HTML')
    expect(previewButton).toBeTruthy()
    await act(async () => previewButton?.click())
    await vi.waitFor(() => expect(document.body.querySelector('iframe[title="HTML 隔离预览"]')?.getAttribute('sandbox')).toBe(''))
    const interactiveButton = document.body.querySelector<HTMLButtonElement>('[data-testid="automation-interactive-preview"]')
    expect(interactiveButton?.textContent).toBe('点选即改')
    await act(async () => interactiveButton?.click())
    await vi.waitFor(() => expect(document.body.querySelector('[data-testid="interactive-code-preview"]')).toBeTruthy())
    expect(document.body.querySelector<HTMLIFrameElement>('[data-testid="code-preview-frame"]')?.getAttribute('sandbox')).toBe('allow-scripts')
  })

  it('validates postMessage bridge payloads before accepting selection or snapshot state', () => {
    expect(parsePreviewBridgeMessage({ channel: CODE_PREVIEW_CHANNEL, version: 1, type: 'ready' })).toEqual({
      channel: CODE_PREVIEW_CHANNEL, version: 1, type: 'ready',
    })
    expect(parsePreviewBridgeMessage({ channel: 'other', version: 1, type: 'ready' })).toBeNull()
    expect(parsePreviewBridgeMessage({ channel: CODE_PREVIEW_CHANNEL, version: 1, type: 'snapshot', requestId: 1, snapshot: { width: 10, height: 10, root: { tag: 'body', rect: { x: 0, y: 0, width: 10, height: 10 }, style: {}, children: [] } } })?.type).toBe('snapshot')
    expect(parsePreviewBridgeMessage({ channel: CODE_PREVIEW_CHANNEL, version: 1, type: 'snapshot', requestId: 1, snapshot: { width: Number.NaN, height: 10, root: {} } })).toBeNull()
  })
})
