// @vitest-environment jsdom
// Unit & mounted regression tests for #2662 (Check Designs #2548, Cursor Chat & Comments #2542).
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { Editor } from './engine'
import { emptySystem } from './design-system'
import { blank, defaultLayout, node, paint, uid } from './model'
import { interfacePreference } from './interface-preference'
import { resetFigmaDevMode, setFigmaDevMode } from './figma-dev-mode'
import { applyDesignCheckFixes, checkDesigns } from './design-ai/check-designs'
import { CheckDesignsPanel } from './CheckDesignsPanel'
import { CursorChat, sanitizeCursorChatText } from './CursorChat'
import { useLocalWindows } from './LocalWindows'
import { useUtilityTools } from './utility-tools'
import { CommentDraftComposer } from './ReviewsPanel'
import { canvasContextItems } from './canvas-menu-model'
import type { DesktopBridge } from './desktop'
import type { DesktopSession } from './desktop-session'

const editors: Editor[] = []
let root: Root | undefined
let host: HTMLDivElement | undefined

function makeEditor(doc = blank('Check 2662')) {
  const editor = new Editor(doc)
  editors.push(editor)
  return editor
}

beforeEach(() => {
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  interfacePreference.reset()
  resetFigmaDevMode()
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
})

afterEach(async () => {
  await act(async () => { root?.unmount() })
  root = undefined
  host?.remove()
  host = undefined
  editors.splice(0).forEach(editor => editor.dispose())
  delete (window as unknown as { coreDesktop?: DesktopBridge }).coreDesktop
  interfacePreference.reset()
  resetFigmaDevMode()
  vi.useRealTimers()
})

describe('#2662 Check Designs regressions', () => {
  test('matches TEXT_FILL, FRAME_FILL, and SHAPE_FILL scoped color variables with node.kind', () => {
    const doc = blank('Scoped Colors')
    const text = node('text', 0, 0, 120, 32)
    text.text = 'Hello'
    text.fills = [paint('#112233')]
    const frame = node('frame', 0, 50, 200, 100)
    frame.fills = [paint('#f5f5f5')]
    const shape = node('rectangle', 0, 180, 80, 80)
    shape.fills = [paint('#ff0000')]
    doc.nodes = { [text.id]: text, [frame.id]: frame, [shape.id]: shape }
    doc.pages[0].children = [text.id, frame.id, shape.id]

    const system = doc.designSystem = emptySystem()
    system.collections.c = { name: 'Colors', modes: ['light'], defaultMode: 'light' }
    system.variables.vText = { name: 'Text Ink', collection: 'c', kind: 'color', scopes: ['TEXT_FILL'], values: { light: '#112233' } }
    system.variables.vFrame = { name: 'Surface', collection: 'c', kind: 'color', scopes: ['FRAME_FILL'], values: { light: '#f5f5f5' } }
    system.variables.vShape = { name: 'Alert Red', collection: 'c', kind: 'color', scopes: ['SHAPE_FILL'], values: { light: '#ff0000' } }

    const report = checkDesigns(doc, { pageId: doc.pages[0].id, nodeIds: [], libraries: new Set(), contrast: null })
    expect(report.status).toBe('ok')
    if (report.status !== 'ok') return

    expect(report.rows.colors).toHaveLength(3)
    const byNode = new Map(report.rows.colors.map(row => [row.nodeIds[0], row]))
    expect(byNode.get(text.id)?.choices[0]).toMatchObject({ id: 'vText', exact: true })
    expect(byNode.get(frame.id)?.choices[0]).toMatchObject({ id: 'vFrame', exact: true })
    expect(byNode.get(shape.id)?.choices[0]).toMatchObject({ id: 'vShape', exact: true })
  })

  test('stale multi-fill indices under a 1-fill paint style do not crash Apply all, and layout.mode === none emits zero layout.* findings', () => {
    const doc = blank('Multi Fill & None Layout')
    const box = node('frame', 0, 0, 120, 80)
    box.fills = [paint('#111111'), paint('#222222')]
    box.styleRefs = { fills: 'style-1' }
    box.layout = { ...defaultLayout(), mode: 'none', gap: 16, lineGap: 16, padding: [16, 16, 16, 16] }
    doc.nodes[box.id] = box
    doc.pages[0].children = [box.id]

    const system = doc.designSystem = emptySystem()
    system.collections.t = { name: 'Tokens', modes: ['m'], defaultMode: 'm' }
    system.styles['style-1'] = { name: 'Single Fill', kind: 'paint', value: [paint('#334455')] }
    system.variables.op = { name: 'Full Opacity', collection: 't', kind: 'number', scopes: ['COLOR_OPACITY', 'OPACITY'], values: { m: 1 } }
    system.variables.w = { name: 'Width 120', collection: 't', kind: 'number', scopes: ['WIDTH_HEIGHT'], values: { m: 120 } }
    system.variables.gap = { name: 'Gap 16', collection: 't', kind: 'number', scopes: ['GAP'], values: { m: 16 } }

    const report = checkDesigns(doc, { pageId: doc.pages[0].id, nodeIds: [], libraries: new Set(), contrast: null })
    expect(report.status).toBe('ok')
    if (report.status !== 'ok') return

    const dimFields = report.rows.dimensions.map(row => row.field)
    expect(dimFields).not.toContain('fills.1.opacity')
    expect(dimFields.filter(f => f.startsWith('layout.'))).toEqual([])
    expect(dimFields).toContain('width')

    // Apply all dimensions in a single transaction must not throw.
    const fixes = report.rows.dimensions.filter(r => r.editable && r.choices.length).map(row => ({ row, choice: row.choices[0] }))
    expect(fixes.length).toBeGreaterThan(0)
    expect(() => applyDesignCheckFixes(doc, fixes)).not.toThrow()
    expect(doc.nodes[box.id].bindings?.width).toBe('w')
  })

  test('WCAG contrast resolves bound color variables, color(srgb ...), and Display P3; Display P3 suggests closest tokens', () => {
    const doc = blank('Contrast & P3')
    doc.pages[0].background = '#ffffff'
    doc.colorManagement = { documentSpace: 'display-p3', referenceWhiteNits: 203, peakLuminanceNits: 1000 }

    const varText = node('text', 0, 0, 120, 24)
    varText.text = 'Bound Light'
    varText.fontSize = 14
    varText.fills = [paint('#000000')] // raw fill is dark, but bound variable is near-white!
    varText.bindings = { 'fills.0.color': 'vAlmostWhite' }

    const srgbText = node('text', 0, 30, 120, 24)
    srgbText.text = 'sRGB Light'
    srgbText.fontSize = 14
    srgbText.fills = [paint('color(srgb 0.99 0.99 0.99)')]

    const p3Text = node('text', 0, 60, 120, 24)
    p3Text.text = 'P3 Light'
    p3Text.fontSize = 14
    p3Text.fills = [paint('color(display-p3 0.99 0.99 0.99)')]

    const p3Shape = node('rectangle', 0, 100, 80, 80)
    p3Shape.fills = [paint('color(display-p3 0.98 0.1 0.1)')]

    doc.nodes = { [varText.id]: varText, [srgbText.id]: srgbText, [p3Text.id]: p3Text, [p3Shape.id]: p3Shape }
    doc.pages[0].children = [varText.id, srgbText.id, p3Text.id, p3Shape.id]

    const system = doc.designSystem = emptySystem()
    system.collections.c = { name: 'Palette', modes: ['light'], defaultMode: 'light' }
    system.variables.vAlmostWhite = { name: 'Near White', collection: 'c', kind: 'color', scopes: ['TEXT_FILL'], values: { light: '#fefefe' } }
    system.variables.vP3Red = { name: 'P3 Crimson', collection: 'c', kind: 'color', scopes: ['SHAPE_FILL'], values: { light: 'color(display-p3 1 0.1 0.1)' } }
    system.variables.vP3Blue = { name: 'P3 Blue', collection: 'c', kind: 'color', scopes: ['SHAPE_FILL'], values: { light: 'color(display-p3 0.1 0.2 1)' } }

    const report = checkDesigns(doc, { pageId: doc.pages[0].id, nodeIds: [], libraries: new Set(), contrast: 'AA' })
    expect(report.status).toBe('ok')
    if (report.status !== 'ok') return

    const contrastNodeIds = report.rows.colors
      .filter(row => row.kind === 'contrast')
      .flatMap(row => row.nodeIds)
    expect(contrastNodeIds).toContain(varText.id)
    expect(contrastNodeIds).toContain(srgbText.id)
    expect(contrastNodeIds).toContain(p3Text.id)

    const p3Row = report.rows.colors.find(row => row.kind === 'variable' && row.nodeIds.includes(p3Shape.id))
    expect(p3Row).toBeDefined()
    expect(p3Row!.choices[0]).toMatchObject({ id: 'vP3Red', exact: false })
  })

  test('CheckDesignsPanel includes a library restored via undo instead of keeping it stuck in excluded-library', async () => {
    const doc = blank('Library Undo')
    doc.schemaVersion = 4
    const libId = uid()
    const shape = node('rectangle', 0, 0, 80, 80)
    shape.bindings = { 'fills.0.color': `${libId}/brand` }
    doc.nodes[shape.id] = shape
    doc.pages[0].children = [shape.id]
    const system = doc.designSystem = emptySystem()
    system.collections.local = { name: 'Local', modes: ['m'], defaultMode: 'm' }
    system.variables[`${libId}/brand`] = { name: 'Brand', collection: 'local', kind: 'color', values: { m: '#0055ff' } }
    system.libraries[libId] = { name: 'Brand Kit', version: 1, digest: 'd', componentIds: [], nodeMap: {} }

    const editor = makeEditor(doc)
    // Remove library before opening panel, then undo after panel mounts.
    editor.change('Remove library', draft => {
      delete draft.designSystem!.libraries[libId]
    })

    await act(async () => {
      root!.render(
        <CheckDesignsPanel
          editor={editor}
          scope={{ pageId: doc.pages[0].id, nodeIds: [], session: editor.sessionGeneration, opener: null }}
          close={() => {}}
          onVisual={() => {}}
        />,
      )
    })
    expect(document.body.querySelector('[data-check-reason="missing-library"]')).not.toBeNull()

    await act(async () => { editor.undo() })
    expect(document.body.querySelector('[data-check-reason="missing-library"]')).toBeNull()
    expect(document.body.querySelector('[data-check-reason="excluded-library"]')).toBeNull()
  })
})

describe('#2662 Cursor Chat & Comments regressions', () => {
  test('CursorChat normalizes pasted Tab characters and LocalWindows syncs view immediately on page switch', async () => {
    expect(sanitizeCursorChatText('hello\tworld')).toBe('hello world')
    expect(sanitizeCursorChatText('line1\nline2\u0007')).toBe('line1 line2')

    const onText = vi.fn()
    vi.useFakeTimers()
    await act(async () => {
      root!.render(
        <CursorChat
          canvas={host!}
          point={{ x: 100, y: 100 }}
          label="Cursor chat"
          placeholder="Say something"
          onText={onText}
          onClose={() => {}}
        />,
      )
    })
    const input = document.body.querySelector<HTMLInputElement>('[data-testid="cursor-chat-input"]')!
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, 'hello\tworld')
      input.dispatchEvent(new Event('input', { bubbles: true }))
    })
    expect(input.value).toBe('hello world')
    await act(async () => { await vi.advanceTimersByTimeAsync(60) })
    expect(onText).toHaveBeenCalledWith('hello world')
    vi.useRealTimers()

    // Page switch immediately flushes observe() and delivers cursor chat without waiting 1-3s.
    const doc = blank('Page Switch Chat')
    const page2Id = uid()
    doc.pages.push({ id: page2Id, name: 'Page 2', children: [], background: '#ffffff' })
    const editor = makeEditor(doc)

    let hostView: { documentId: string; pageId: string } | undefined
    const posted: Array<{ text: string; documentId: string; pageId: string }> = []
    const observe = vi.fn(async (req: { documentId: string; pageId: string }) => {
      hostView = { documentId: req.documentId, pageId: req.pageId }
      return { status: 'ok' as const, viewHash: `${req.pageId}`, peers: [], documents: [] }
    })
    const post = vi.fn(async (req: { text: string; documentId: string; pageId: string }) => {
      if (!hostView || hostView.documentId !== req.documentId || hostView.pageId !== req.pageId) {
        return { status: 'cancelled' as const }
      }
      posted.push(req)
      return { status: 'ok' as const }
    })
    ;(window as unknown as { coreDesktop?: DesktopBridge }).coreDesktop = {
      version: 1,
      live: { initial: vi.fn(), observe, openWindow: vi.fn() },
      cursorChat: { post, onMessage: () => () => {} },
    } as unknown as DesktopBridge
    const session = {
      status: { busy: false },
      save: vi.fn(async () => true),
      refreshLocalHead: vi.fn(async () => false),
    } as unknown as DesktopSession

    let capturedPost: ((text: string) => void) | undefined
    function LiveHarness() {
      const live = useLocalWindows(editor, session, true)
      capturedPost = live.postCursorChat
      return null
    }

    await act(async () => {
      root!.render(<LiveHarness />)
      await Promise.resolve()
      await Promise.resolve()
    })
    expect(hostView?.pageId).toBe(doc.pages[0].id)

    // Switch page and immediately post message with a Tab character — zero delay!
    await act(async () => {
      editor.switchPage(page2Id)
      capturedPost?.('after\tswitch')
      await Promise.resolve()
      await Promise.resolve()
      await Promise.resolve()
      await Promise.resolve()
    })
    expect(hostView?.pageId).toBe(page2Id)
    expect(posted).toEqual([{ text: 'after switch', documentId: doc.id, pageId: page2Id }])
  })

  test('Comments tool respects uncommitted draft protection on canvas click and unhides comments when saving a new pin', async () => {
    interfacePreference.set({ uiMode: 'figma', figmaComments: false })
    const doc = blank('Comments 2662')
    const editor = makeEditor(doc)
    editor.set({
      tool: 'comments',
      commentDraft: { position: { x: 100, y: 100 }, kind: 'comment' },
    })

    let utilityStart: ((e: React.PointerEvent, p: { x: number; y: number }, zoom: number) => boolean) | undefined
    function CommentsHarness() {
      const utility = useUtilityTools(editor, 'comments', () => null, 1)
      utilityStart = utility.start
      const draft = editor.state.commentDraft
      return (
        <>
          <svg>{utility.pins}</svg>
          {draft && (
            <CommentDraftComposer
              editor={editor}
              draft={draft}
              view={{ x: 0, y: 0, zoom: 1 }}
              viewport={{ width: 800, height: 600 }}
            />
          )}
        </>
      )
    }

    await act(async () => {
      root!.render(<CommentsHarness />)
    })

    const textarea = host!.querySelector<HTMLTextAreaElement>('textarea')!
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(textarea, 'Uncommitted feedback')
      textarea.dispatchEvent(new Event('input', { bubbles: true }))
    })
    expect(textarea.value).toBe('Uncommitted feedback')

    // Clicking another spot on canvas while typing must NOT wipe the uncommitted draft.
    await act(async () => {
      utilityStart!({ button: 0, isPrimary: true } as React.PointerEvent, { x: 300, y: 300 }, 1)
    })
    expect(editor.state.commentDraft?.position).toEqual({ x: 100, y: 100 })
    expect(textarea.value).toBe('Uncommitted feedback')

    // Saving the new comment while figmaComments is false turns figmaComments back on and renders the pin.
    const submitBtn = Array.from(host!.querySelectorAll<HTMLButtonElement>('button')).find(b => b.type === 'submit' || b.textContent?.includes('发送') || b.textContent?.includes('Post') || b.textContent?.includes('提交'))!
    await act(async () => {
      submitBtn.click()
    })
    expect(editor.state.doc.reviews).toHaveLength(1)
    expect(interfacePreference.getSnapshot().figmaComments).toBe(true)

    await act(async () => {
      root!.render(<CommentsHarness />)
    })
    expect(host!.querySelectorAll('[data-testid="review-pins"] [role="button"]')).toHaveLength(1)
  })

  test('Figma Dev Mode blank-canvas menu exposes Show/Hide comments while keeping Paste here disabled', () => {
    interfacePreference.set({ uiMode: 'figma', locale: 'en' })
    setFigmaDevMode(true)
    const editor = makeEditor(blank('Dev Menu'))
    const items = canvasContextItems(editor, { profile: 'figma-like', platform: 'mac', desktop: true, uiMode: 'figma' }, 'figma', 'empty-canvas')
    const showComments = items.find(i => i.command === 'figma-show-comments')
    const pasteHere = items.find(i => i.command === 'paste-here')
    expect(showComments?.disabled).toBe(false)
    expect(pasteHere?.disabled).toBe(true)
  })
})
