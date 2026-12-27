// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  applyPreviewPromptEdit,
  applyPreviewTextEdit,
  CODE_PREVIEW_CHANNEL,
  CODE_PREVIEW_LIMITS,
  CodePreviewError,
  parsePreviewBridgeMessage,
  previewBridgeScriptIntegrity,
  sandboxedInteractivePreview,
  type CodePreviewSource,
  type PreviewLayerSnapshot,
} from './code-preview-source'
import {
  pastePreviewDesignLayers,
  previewSnapshotToDocument,
} from './preview-design-layers'
import { InteractiveCodePreview } from './InteractiveCodePreview'
import { AutomationDialog } from './AutomationPanel'
import { AutomationPanel } from './AutomationPanelLauncher'
import { Editor } from './engine'
import { emptySystem } from './design-system'
import { resetFigmaDevMode, setFigmaDevMode } from './figma-dev-mode'
import { interfacePreference } from './interface-preference'
import { blank, node, type DesignDocument } from './model'
import type { DesktopBridge } from './desktop'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const roots: Root[] = []
const editors: Editor[] = []

function makeEditor(doc: DesignDocument) {
  const editor = new Editor(doc)
  editors.push(editor)
  return editor
}

function makeSnapshot(childCount: number): PreviewLayerSnapshot {
  return {
    width: 320,
    height: 240,
    root: {
      tag: 'body',
      rect: { x: 0, y: 0, width: 320, height: 240 },
      style: { display: 'block' },
      children: Array.from({ length: childCount }, (_, index) => ({
        tag: 'div',
        name: `Box ${index}`,
        rect: { x: index * 10, y: 0, width: 10, height: 10 },
        style: { 'background-color': '#2563eb' },
        children: [],
      })),
    },
  }
}

function makeDocWithProtectedLibraryPage() {
  const doc = blank('Protected Preview Target')
  doc.schemaVersion = 38
  const libPageId = 'page-ext-lib'
  doc.pages.push({ id: libPageId, name: 'External Library', children: [], background: '#ffffff' })
  doc.designSystem = {
    ...emptySystem(),
    libraries: {
      lib1: {
        name: 'External UI Kit',
        version: 1,
        digest: 'a'.repeat(64),
        componentIds: [],
        nodeMap: {},
        pageId: libPageId,
      },
    },
  }
  const rect = node('rectangle', 0, 0, 80, 40)
  doc.nodes[rect.id] = rect
  doc.pages[0].children.push(rect.id)
  return { doc, libPageId }
}

beforeEach(() => {
  document.body.innerHTML = ''
  interfacePreference.reset()
  interfacePreference.set({ uiMode: 'figma', locale: 'zh-CN' })
  resetFigmaDevMode()
  setFigmaDevMode(false)
})

afterEach(async () => {
  for (const root of roots.splice(0)) {
    await act(async () => root.unmount())
  }
  for (const editor of editors.splice(0)) editor.dispose()
  document.body.innerHTML = ''
  interfacePreference.reset()
  resetFigmaDevMode()
  vi.doUnmock('./AutomationPanel')
  vi.restoreAllMocks()
})

describe('#7700 code-preview-source & preview-design-layers security and boundary fixes', () => {
  it('7700.1 injects CSP, CSS, and bridge script at parsed element offsets outside comments and strips meta refresh', () => {
    const html =
      '<!doctype html><html><!-- <head> --><head><!-- </head> -->' +
      '<meta http-equiv="refresh" content="0;url=https://evil.example/">' +
      '</head><body><!-- </body> --><main class="design-scene"><div data-node-id="n1">hi</div></main></body></html>'
    const preview = sandboxedInteractivePreview({ html, css: 'main { color: #111; }' })
    expect(preview.sandbox).toBe('allow-scripts')
    expect(preview.srcDoc).not.toMatch(/http-equiv\s*=\s*["']?refresh/i)

    const fakeHeadCommentEnd = preview.srcDoc.indexOf('<!-- <head> -->') + '<!-- <head> -->'.length
    const realHeadStart = preview.srcDoc.indexOf('<head>', fakeHeadCommentEnd)
    const cspAt = preview.srcDoc.indexOf('<meta http-equiv="Content-Security-Policy"')
    const fakeHeadCloseComment = preview.srcDoc.indexOf('<!-- </head> -->')
    const styleAt = preview.srcDoc.indexOf('<style>main { color: #111; }</style>')
    const realHeadClose = preview.srcDoc.indexOf('</head>', fakeHeadCloseComment + '<!-- </head> -->'.length)
    const fakeBodyCloseComment = preview.srcDoc.indexOf('<!-- </body> -->')
    const scriptAt = preview.srcDoc.indexOf('<script>')
    const realBodyClose = preview.srcDoc.indexOf('</body>', fakeBodyCloseComment + '<!-- </body> -->'.length)

    expect(realHeadStart).toBeGreaterThanOrEqual(fakeHeadCommentEnd)
    expect(cspAt).toBeGreaterThan(realHeadStart)
    expect(cspAt).toBeLessThan(fakeHeadCloseComment)
    expect(styleAt).toBeGreaterThan(fakeHeadCloseComment)
    expect(styleAt).toBeLessThan(realHeadClose)
    expect(scriptAt).toBeGreaterThan(fakeBodyCloseComment)
    expect(scriptAt).toBeLessThan(realBodyClose)

    // Unclosed trailing comment cannot swallow bridge script.
    const unclosed = sandboxedInteractivePreview({ html: '<div>hi</div><!-- unclosed', css: '' })
    expect(unclosed.srcDoc.indexOf('<script>')).toBeLessThan(unclosed.srcDoc.indexOf('<!-- unclosed'))

    // Bridge integrity hash matches desktop security.mjs CSP hash.
    expect(previewBridgeScriptIntegrity()).toBe('sha256-KdHyHZRQLk+kbQ4ViiOXywUZja1LgQ6qWpnzKl0VaGE=')
  })

  it('7700.2 guards non-finite maxNodes (NaN / Infinity) against bypassing the node limit', () => {
    const snap25 = makeSnapshot(25)
    expect(previewSnapshotToDocument(snap25, { maxNodes: 5 }).layerCount).toBe(5)

    // With maxNodes: NaN, limit falls back to CODE_PREVIEW_LIMITS.maxNodes instead of bypassing.
    const overLimit = makeSnapshot(CODE_PREVIEW_LIMITS.maxNodes + 5)
    const nanResult = previewSnapshotToDocument(overLimit, { maxNodes: Number.NaN })
    expect(nanResult.layerCount).toBe(CODE_PREVIEW_LIMITS.maxNodes)
    expect(nanResult.warnings.length).toBeGreaterThan(0)

    const infResult = previewSnapshotToDocument(overLimit, { maxNodes: Number.POSITIVE_INFINITY })
    expect(infResult.layerCount).toBe(CODE_PREVIEW_LIMITS.maxNodes)
  })

  it('7700.3 pastePreviewDesignLayers fails closed on protected external library, internal, and auxiliary pages', () => {
    const { doc, libPageId } = makeDocWithProtectedLibraryPage()
    const editor = makeEditor(doc)
    editor.switchPage(libPageId)

    const snap = makeSnapshot(3)
    expect(() => pastePreviewDesignLayers(editor, snap, { locale: 'en' })).toThrow(/Protected pages are read-only/)
    expect(editor.state.doc.pages.find(p => p.id === libPageId)?.children).toEqual([])

    // Also blocks Figma internalPages and Sketch auxiliary pages.
    const doc2 = blank('Internal page')
    doc2.designSystem = {
      ...emptySystem(),
      sketchContainers: {
        figDocument: { source: 'figma', internalPages: [doc2.pages[0].id] },
      },
    }
    const ed2 = makeEditor(doc2)
    expect(() => pastePreviewDesignLayers(ed2, snap, { locale: 'zh-CN' })).toThrow(/受保护页面为只读/)
    expect(ed2.state.doc.pages[0].children).toEqual([])
  })

  it('7700.4 applyPreviewTextEdit rejects void and self-closing elements without corrupting HTML', () => {
    const imgSource: CodePreviewSource = {
      html: '<main class="design-scene"><img data-node-id="img1" src="data:image/png;base64,AAAA" alt="pic"><input data-node-id="in1" value="x"><br data-node-id="br1"><div data-node-id="sc1" /></main>',
      css: '',
    }
    for (const nodeId of ['img1', 'in1', 'br1', 'sc1']) {
      let caught: unknown
      try {
        applyPreviewTextEdit(imgSource, { nodeId }, 'HELLO')
      } catch (error) {
        caught = error
      }
      expect(caught).toBeInstanceOf(CodePreviewError)
      expect((caught as CodePreviewError).code).toBe('non_text_element')
    }
    const promptResult = applyPreviewPromptEdit(imgSource, { nodeId: 'img1' }, 'change text to HELLO')
    expect(promptResult).toMatchObject({ ok: false, code: 'non_text_element' })
  })

  it('7700.5 parsePreviewBridgeMessage blocks prototype keys on null-proto style and marks truncated on dropped or capped children', () => {
    const parsed = parsePreviewBridgeMessage({
      channel: CODE_PREVIEW_CHANNEL,
      version: 1,
      type: 'snapshot',
      requestId: 7,
      snapshot: {
        width: 200,
        height: 100,
        root: {
          tag: 'body',
          rect: { x: 0, y: 0, width: 200, height: 100 },
          style: { constructor: 'pwned', prototype: 'evil', color: '#000000' },
          children: [
            {
              tag: 'INVALID_BAD_TAG_$$$',
              rect: { x: 0, y: 0, width: 10, height: 10 },
              style: {},
              children: [],
            },
          ],
        },
      },
    })
    expect(parsed?.type).toBe('snapshot')
    if (parsed?.type !== 'snapshot') return
    expect(Object.getPrototypeOf(parsed.snapshot.root.style)).toBeNull()
    expect(Object.hasOwn(parsed.snapshot.root.style, 'constructor')).toBe(false)
    expect(Object.hasOwn(parsed.snapshot.root.style, 'prototype')).toBe(false)
    expect(parsed.snapshot.root.style.color).toBe('#000000')
    expect(parsed.snapshot.root.children).toEqual([])
    expect(parsed.snapshot.truncated).toBe(true)

    // Exceeding maxDepth sets truncated: true.
    let deep: Record<string, unknown> = { tag: 'div', rect: { x: 0, y: 0, width: 10, height: 10 }, style: {}, children: [] }
    for (let i = 0; i <= CODE_PREVIEW_LIMITS.maxDepth + 2; i += 1) {
      deep = { tag: 'div', rect: { x: 0, y: 0, width: 10, height: 10 }, style: {}, children: [deep] }
    }
    const deepParsed = parsePreviewBridgeMessage({
      channel: CODE_PREVIEW_CHANNEL,
      version: 1,
      type: 'snapshot',
      requestId: 8,
      snapshot: { width: 100, height: 100, root: deep },
    })
    expect(deepParsed?.type === 'snapshot' && deepParsed.snapshot.truncated).toBe(true)
  })
})

describe('#7764 AutomationDialog/Launcher portal, busy guard, redaction, NumberField, and InteractiveCodePreview guards', () => {
  it('7764.2 & 7764.3 AutomationDialog portals to document.body, uses NumberField, redacts raw errors, and enforces busy close/backdrop guards', async () => {
    const editor = makeEditor(blank('Automation #7764'))
    let resolveSave!: (value: { auditEnabled: boolean; retentionDays: number; maxAuditEntries: number; preferredScope: 'read'; updatedAt: number }) => void
    const savePromise = new Promise<{ auditEnabled: boolean; retentionDays: number; maxAuditEntries: number; preferredScope: 'read'; updatedAt: number }>(resolve => {
      resolveSave = resolve
    })
    const statusPayload = {
      enabled: false,
      connectedClients: 0,
      pendingRequests: 0,
      journal: [],
      auditError: 'SQLITE_CANTOPEN /Users/secret/Library/Application Support/audit.db',
      figmaMcp: { available: false, reason: 'EADDRINUSE 127.0.0.1:4321 /private/tmp/secret.sock' },
      sketchMcp: { available: false, reason: 'spawn /usr/local/bin/node ENOENT' },
    }
    const config = { auditEnabled: true, retentionDays: 30, maxAuditEntries: 1000, preferredScope: 'read' as const, updatedAt: 0 }
    const automation = {
      status: vi.fn(async () => statusPayload),
      onStatus: vi.fn(() => () => {}),
      config: vi.fn(async () => config),
      configure: vi.fn(() => savePromise),
    }

    const shell = document.createElement('div')
    shell.className = 'editor-shell'
    document.body.appendChild(shell)
    const parentPointerDowns = vi.fn()
    shell.addEventListener('pointerdown', parentPointerDowns)
    const bodyPointerDowns = vi.fn()
    document.body.addEventListener('pointerdown', bodyPointerDowns)

    const onClose = vi.fn()
    const root = createRoot(shell)
    roots.push(root)
    await act(async () => {
      root.render(<AutomationDialog editor={editor} desktop={{ automation } as unknown as DesktopBridge} onClose={onClose} />)
    })

    // 1. Portaled directly to document.body, NOT inside .editor-shell.
    expect(shell.querySelector('[role="dialog"]')).toBeNull()
    const dialog = document.body.querySelector<HTMLElement>('[role="dialog"]')
    expect(dialog).not.toBeNull()
    expect(dialog?.parentElement?.parentElement).toBe(document.body)

    // 2. Raw host paths & OS error details are redacted.
    const bodyText = document.body.textContent ?? ''
    expect(bodyText).not.toContain('/Users/secret')
    expect(bodyText).not.toContain('SQLITE_CANTOPEN')
    expect(bodyText).not.toContain('EADDRINUSE')
    expect(bodyText).not.toContain('/private/tmp/secret.sock')
    expect(bodyText).not.toContain('/usr/local/bin/node')
    expect(bodyText).not.toContain('ENOENT')

    // 3. Retention days uses app-owned NumberField (0 native <input type="number">).
    const readBtn = [...document.body.querySelectorAll('button')].find(b => b.textContent === '读取记录设置')
    expect(readBtn).toBeTruthy()
    await act(async () => { readBtn?.click() })
    expect(document.body.querySelectorAll('input[type="number"]')).toHaveLength(0)
    expect(document.body.querySelector('input[role="spinbutton"][aria-label="保留天数"]')).not.toBeNull()

    // 4. Enter busy state: backdrop does not leak pointerdown, close button is disabled, and Escape does not close.
    const saveBtn = [...document.body.querySelectorAll('button')].find(b => b.textContent === '保存记录设置')
    await act(async () => { saveBtn?.click() })
    const closeBtn = document.body.querySelector<HTMLButtonElement>('.dialog-close-btn')
    expect(closeBtn?.disabled).toBe(true)

    const backdrop = document.body.querySelector<HTMLElement>('.modal-backdrop')
    const ptrEvent = new Event('pointerdown', { bubbles: true, cancelable: true })
    await act(async () => { backdrop?.dispatchEvent(ptrEvent) })
    expect(ptrEvent.defaultPrevented).toBe(true)
    expect(parentPointerDowns).not.toHaveBeenCalled()
    expect(bodyPointerDowns).not.toHaveBeenCalled()
    expect(onClose).not.toHaveBeenCalled()

    await act(async () => {
      closeBtn?.click()
      dialog?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))
    })
    expect(onClose).not.toHaveBeenCalled()

    // Finish busy task -> Escape and close button work again.
    await act(async () => { resolveSave(config); await Promise.resolve() })
    expect(document.body.querySelector<HTMLButtonElement>('.dialog-close-btn')?.disabled).toBe(false)
    await act(async () => {
      dialog?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))
    })
    expect(onClose).toHaveBeenCalledTimes(1)
    document.body.removeEventListener('pointerdown', bodyPointerDowns)
  })

  it('7764.3 AutomationPanelLauncher loading/error dialog portals to document.body and redacts raw load errors', async () => {
    vi.doMock('./AutomationPanel', () => Promise.reject(new Error('Failed to load file:///Users/secret/app/chunk.js')))
    const editor = makeEditor(blank('Launcher #7764'))
    const shell = document.createElement('div')
    document.body.appendChild(shell)
    const root = createRoot(shell)
    roots.push(root)
    await act(async () => {
      root.render(<AutomationPanel editor={editor} desktop={undefined} />)
    })
    const openBtn = [...shell.querySelectorAll('button')].find(b => b.textContent === '设计 API')
    await act(async () => {
      openBtn?.click()
      await vi.dynamicImportSettled()
    })
    expect(shell.querySelector('[role="dialog"]')).toBeNull()
    const alert = document.body.querySelector('[role="alert"]')
    expect(alert?.textContent).toContain('面板载入失败：')
    expect(alert?.textContent).not.toContain('/Users/secret')
    expect(alert?.textContent).not.toContain('chunk.js')
  })

  it('7764.2 & 7764.4 InteractiveCodePreview uses NumberField, localizes zh-CN chrome, blocks protected pages & read-only editing, and localizes errors', async () => {
    const { doc, libPageId } = makeDocWithProtectedLibraryPage()
    const editor = makeEditor(doc)
    editor.switchPage(libPageId)

    const source: CodePreviewSource = {
      html: '<!doctype html><html><body><main class="design-scene"><div data-node-id="n1" style="font-size:18px;font-weight:600">Hello</div></main></body></html>',
      css: '.design-scene { width: 200px; height: 100px; }',
    }
    const host = document.createElement('div')
    document.body.appendChild(host)
    const root = createRoot(host)
    roots.push(root)

    await act(async () => {
      root.render(<InteractiveCodePreview editor={editor} initialSource={source} initialName="Preview" locale="zh-CN" />)
    })

    // 1. zh-CN localized badge & copy button (no raw English).
    expect(host.querySelector('.code-preview-badge')?.textContent).toBe('点选即改')
    const copyBtn = host.querySelector<HTMLButtonElement>('[data-testid="copy-as-design-layers"]')
    expect(copyBtn?.textContent).toBe('复制为设计图层')

    // 2. Protected external library page forces readOnly: button disabled, notice shown, textareas & toolbar locked.
    expect(copyBtn?.disabled).toBe(true)
    expect(host.querySelector('[data-testid="code-preview-readonly-notice"]')).not.toBeNull()

    const frame = host.querySelector<HTMLIFrameElement>('iframe')
    const selectionPayload = {
      channel: CODE_PREVIEW_CHANNEL,
      version: 1,
      type: 'select',
      selection: {
        tag: 'div',
        nodeId: 'n1',
        elementId: '',
        path: [0, 0],
        name: 'Card',
        component: '',
        layout: '',
        text: 'Hello',
        rect: { x: 0, y: 0, width: 120, height: 40 },
        style: { 'font-size': '18px', 'font-weight': '600', display: 'block', 'flex-direction': 'row' },
      },
    }
    await act(async () => {
      window.dispatchEvent(new MessageEvent('message', { data: selectionPayload, source: frame?.contentWindow }))
    })

    // Zero native <input type="number">, two app-owned spinbutton NumberFields for 字号 & 字重.
    expect(host.querySelectorAll('input[type="number"]')).toHaveLength(0)
    const fontSizeField = host.querySelector<HTMLInputElement>('input[role="spinbutton"][aria-label="字号"]')
    const fontWeightField = host.querySelector<HTMLInputElement>('input[role="spinbutton"][aria-label="字重"]')
    expect(fontSizeField?.disabled).toBe(true)
    expect(fontWeightField?.disabled).toBe(true)

    // Every input, textarea, combobox, and apply-prompt button is disabled while read-only on protected page.
    const toolbar = host.querySelector<HTMLElement>('[data-testid="point-and-edit-toolbar"]')
    expect(toolbar).not.toBeNull()
    for (const input of toolbar?.querySelectorAll<HTMLInputElement>('input') ?? []) {
      expect(input.disabled).toBe(true)
    }
    for (const combo of toolbar?.querySelectorAll<HTMLButtonElement>('button[role="combobox"]') ?? []) {
      expect(combo.disabled).toBe(true)
    }
    expect(host.querySelector<HTMLButtonElement>('button[aria-label="应用提示"]')?.disabled).toBe(true)
    for (const area of host.querySelectorAll<HTMLTextAreaElement>('textarea')) {
      expect(area.disabled).toBe(true)
      expect(area.readOnly).toBe(true)
    }

    // 3. Switch to normal writable page -> controls become editable; entering Dev Mode locks them again.
    await act(async () => { editor.switchPage(doc.pages[0].id) })
    expect(host.querySelector<HTMLButtonElement>('[data-testid="copy-as-design-layers"]')?.disabled).toBe(false)
    expect(host.querySelector<HTMLInputElement>('input[role="spinbutton"][aria-label="字号"]')?.disabled).toBe(false)

    // Editing font size via NumberField updates HTML style.
    const sizeInput = host.querySelector<HTMLInputElement>('input[role="spinbutton"][aria-label="字号"]')
    await act(async () => {
      if (!sizeInput) return
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.call(sizeInput, '24')
      sizeInput.dispatchEvent(new Event('input', { bubbles: true }))
      sizeInput.dispatchEvent(new Event('change', { bubbles: true }))
      sizeInput.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }))
    })
    expect(host.querySelector<HTMLTextAreaElement>('textarea[aria-label="HTML 源码"]')?.value).toContain('font-size:24px')

    // Invalid source error in zh-CN is localized (no raw English exception message).
    const htmlArea = host.querySelector<HTMLTextAreaElement>('textarea[aria-label="HTML 源码"]')
    await act(async () => {
      if (!htmlArea) return
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')?.set?.call(htmlArea, '<script>alert(1)</script>')
      htmlArea.dispatchEvent(new Event('input', { bubbles: true }))
      htmlArea.dispatchEvent(new Event('change', { bubbles: true }))
    })
    const errText = host.querySelector('[role="alert"]')?.textContent ?? ''
    expect(errText).toContain('预览源码无效：')
    expect(errText).not.toContain('Scripts are not allowed')

    // Entering Figma Dev Mode locks editing again.
    await act(async () => { setFigmaDevMode(true) })
    expect(host.querySelector<HTMLButtonElement>('[data-testid="copy-as-design-layers"]')?.disabled).toBe(true)
    expect(host.querySelector<HTMLTextAreaElement>('textarea[aria-label="HTML 源码"]')?.disabled).toBe(true)
  })
})
