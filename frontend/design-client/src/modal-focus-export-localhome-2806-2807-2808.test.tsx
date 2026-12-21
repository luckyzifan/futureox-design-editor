// Comprehensive regression suite for:
// - #2806: Chromium/Blink focusout + microtask focus-steal fix in useModalOwnership & PluginPanel
// - #2807: ExportPanel MP4/WebM Blob URL retention, clip-switch FPS preservation, Sketch light .check-row contrast
// - #2808: LocalHome atomic batch trash, selection pruning, new-folder blur unlock, viewport-clamped menus,
//          cleared search across Templates/Libraries, Shift-select reset, narrow wrap & localized timestamps.
// @ts-expect-error jsdom is a test-only dependency.
import { JSDOM } from 'jsdom'
import { act, useRef } from 'react'
import type { Root } from 'react-dom/client'
import { readFileSync } from 'node:fs'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { Editor } from './engine'
import { blank, node, uid } from './model'
import { pose } from './animation'
import { interfacePreference } from './interface-preference'
import { useNativeEditorMenu } from './native-editor-menu'
import { modalKeyDown, useModalOwnership } from './modal-keyboard'
import { SketchSymbolDialog } from './SketchSymbolDialog'
import { SpecificationDialog } from './SpecificationDialog'
import { ExportPanel, exportRequestKey, motionExportRequestKey } from './ExportPanel'
import { defaultMotionFps, motionClipExportDurationMs, resolveMotionFpsForClip } from './motion-preview'
import { clampFloatingMenuPosition, LocalHome } from './LocalHome'
import type { HomeEntry, HomeSource } from './local-home-source'
import { PluginPanel } from './plugins/PluginPanel'

let dom: JSDOM
let root: Root
let mount: HTMLElement

beforeEach(async () => {
  dom = new JSDOM('<!doctype html><html><body></body></html>', { url: 'https://design.invalid/' })
  for (const name of [
    'window', 'document', 'navigator', 'HTMLElement', 'HTMLInputElement', 'HTMLTextAreaElement',
    'HTMLSelectElement', 'HTMLButtonElement', 'Element', 'Node', 'Event', 'FocusEvent',
    'KeyboardEvent', 'MouseEvent', 'StorageEvent', 'localStorage',
  ]) {
    vi.stubGlobal(name, name === 'window' ? dom.window : dom.window[name as 'document'])
  }
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  class FakeWorker {
    onmessage: ((event: MessageEvent) => void) | null = null
    constructor(_url: unknown, _options?: unknown) {}
    postMessage() {}
    terminate() {}
    addEventListener() {}
    removeEventListener() {}
  }
  vi.stubGlobal('Worker', FakeWorker)
  dom.window.Worker = FakeWorker as unknown as typeof Worker
  dom.window.matchMedia = (query: string) => ({
    matches: false, media: query, onchange: null,
    addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {},
    dispatchEvent() { return false },
  }) as unknown as MediaQueryList
  Object.defineProperty(dom.window, 'innerWidth', { configurable: true, value: 1280 })
  Object.defineProperty(dom.window, 'innerHeight', { configurable: true, value: 800 })
  interfacePreference.reset()
  interfacePreference.set({ locale: 'en', uiMode: 'sketch' })
  mount = document.createElement('div')
  document.body.append(mount)
  const { createRoot } = await import('react-dom/client')
  root = createRoot(mount)
})

afterEach(async () => {
  await act(async () => root.unmount())
  interfacePreference.reset()
  delete (dom.window as unknown as { coreDesktop?: unknown }).coreDesktop
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  dom.window.close()
})

/**
 * Simulate Chromium/Blink's exact focus-transition ordering:
 * 1. Focus leaves `from` while `document.activeElement` is transiently `document.body`.
 * 2. `focusout` dispatches on `from` with `relatedTarget = to`.
 * 3. Microtasks flush BEFORE Blink commits `document.activeElement = to` and fires `focusin`.
 * 4. Blink commits `document.activeElement = to` and fires `focusin`.
 * 5. Macrotasks (`setTimeout(..., 0)`) flush afterwards.
 */
async function simulateBlinkFocusMove(from: HTMLElement, to: HTMLElement) {
  from.blur()
  expect(document.activeElement).toBe(document.body)
  from.dispatchEvent(new dom.window.FocusEvent('focusout', { bubbles: true, relatedTarget: to }))
  // Microtask checkpoint while activeElement is still transiently document.body
  await Promise.resolve()
  await Promise.resolve()
  // Blink must NOT have yanked focus back to `from` during the microtask checkpoint!
  expect(document.activeElement).toBe(document.body)
  // Blink commits focus onto `to` and dispatches focusin
  to.focus()
  await new Promise(resolve => setTimeout(resolve, 0))
}

function setFieldValue(field: HTMLInputElement | HTMLTextAreaElement, value: string) {
  const proto = field instanceof dom.window.HTMLTextAreaElement
    ? dom.window.HTMLTextAreaElement.prototype
    : dom.window.HTMLInputElement.prototype
  Object.getOwnPropertyDescriptor(proto, 'value')!.set!.call(field, value)
  field.dispatchEvent(new dom.window.Event('input', { bubbles: true }))
}

// ---------------------------------------------------------------------------
// #2806: Modal focus ownership & PluginPanel Blink focusout regression tests
// ---------------------------------------------------------------------------

test('#2806: SketchSymbolDialog survives Blink focusout+microtask move from Component name to Group without overwriting name', async () => {
  const doc = blank('Symbol Doc')
  const rect = node('rectangle', 0, 0, 100, 80)
  rect.name = 'PrimaryButton'
  doc.nodes[rect.id] = rect
  doc.pages[0].children = [rect.id]
  const editor = new Editor(doc)
  editor.select([rect.id])
  try {
    await act(async () => {
      root.render(
        <SketchSymbolDialog
          editor={editor}
          target={{ ids: [rect.id], documentId: doc.id, page: doc.pages[0].id, generation: editor.sessionGeneration }}
          onClose={() => {}}
        />,
      )
    })
    const dialog = document.querySelector<HTMLElement>('[role="dialog"]')!
    const inputs = [...dialog.querySelectorAll<HTMLInputElement>('input')]
    expect(inputs.length).toBeGreaterThanOrEqual(2)
    const [nameInput, groupInput] = inputs
    expect(document.activeElement).toBe(nameInput)

    // Move focus from Component name -> Group with exact Blink transient-body microtask sequence
    await act(async () => {
      await simulateBlinkFocusMove(nameInput, groupInput)
    })
    expect(document.activeElement).toBe(groupInput)

    await act(async () => {
      setFieldValue(groupInput, 'Buttons/Primary')
    })
    expect(nameInput.value).toBe('PrimaryButton')
    expect(groupInput.value).toBe('Buttons/Primary')
  } finally {
    editor.dispose()
  }
})

test('#2806: SpecificationDialog survives Blink focusout+microtask move from Markdown textarea to Name input without corrupting body', async () => {
  const doc = blank('Spec Doc')
  const spec = node('text', 0, 0, 320, 200)
  spec.name = 'Checkout Flow Spec'
  spec.text = '# Checkout\nOriginal body'
  doc.nodes[spec.id] = spec
  doc.pages[0].children = [spec.id]
  const editor = new Editor(doc)
  try {
    await act(async () => {
      root.render(
        <SpecificationDialog
          editor={editor}
          session={{ mode: 'edit', node: spec, session: editor.sessionGeneration, documentId: doc.id, page: doc.pages[0].id }}
          onClose={() => {}}
        />,
      )
    })
    const dialog = document.querySelector<HTMLElement>('[role="dialog"]')!
    const textarea = dialog.querySelector<HTMLTextAreaElement>('textarea')!
    const nameInput = dialog.querySelector<HTMLInputElement>('input')!
    expect(document.activeElement).toBe(textarea)

    await act(async () => {
      await simulateBlinkFocusMove(textarea, nameInput)
    })
    expect(document.activeElement).toBe(nameInput)

    await act(async () => {
      setFieldValue(nameInput, 'NEW_SPEC_NAME')
    })
    expect(nameInput.value).toBe('NEW_SPEC_NAME')
    expect(textarea.value).toBe('# Checkout\nOriginal body')
  } finally {
    editor.dispose()
  }
})

test('#2806: useModalOwnership allows in-modal & color-popover focus transitions while strictly containing genuine escape', async () => {
  const outside = document.createElement('button')
  outside.textContent = 'Outside'
  const popover = document.createElement('div')
  popover.className = 'property-color-popover'
  const popoverInput = document.createElement('input')
  popover.append(popoverInput)
  document.body.append(outside, popover)

  function MultiFieldModal() {
    const dialogRef = useRef<HTMLDivElement>(null)
    const firstRef = useRef<HTMLInputElement>(null)
    useModalOwnership(dialogRef, firstRef)
    return (
      <div ref={dialogRef} role="dialog" aria-modal="true" tabIndex={-1} onKeyDown={e => modalKeyDown(e, () => {})}>
        <input ref={firstRef} aria-label="First" defaultValue="one" />
        <input aria-label="Second" defaultValue="two" />
        <button type="button">Action</button>
      </div>
    )
  }

  await act(async () => { root.render(<MultiFieldModal />) })
  const first = document.querySelector<HTMLInputElement>('[aria-label="First"]')!
  const second = document.querySelector<HTMLInputElement>('[aria-label="Second"]')!
  const action = document.querySelector<HTMLButtonElement>('[role="dialog"] button')!
  expect(document.activeElement).toBe(first)

  // 1. Blink focus transition First -> Second -> Action
  await act(async () => { await simulateBlinkFocusMove(first, second) })
  expect(document.activeElement).toBe(second)
  await act(async () => { await simulateBlinkFocusMove(second, action) })
  expect(document.activeElement).toBe(action)

  // 2. Owned body-portaled color popover stays allowed
  await act(async () => { await simulateBlinkFocusMove(action, popoverInput) })
  expect(document.activeElement).toBe(popoverInput)

  // 3. Disabling the focused control drops focus to BODY -> macrotask re-homes inside modal
  await act(async () => {
    action.focus()
    action.blur()
    action.disabled = true
    action.dispatchEvent(new dom.window.FocusEvent('focusout', { bubbles: true, relatedTarget: null }))
    await new Promise(resolve => setTimeout(resolve, 0))
  })
  expect(document.activeElement).toBe(first)

  // 4. Genuine focus escape outside modal is strictly re-homed back into the modal
  await act(async () => {
    outside.removeAttribute('inert')
    outside.focus()
    await new Promise(resolve => setTimeout(resolve, 0))
  })
  expect(document.activeElement).toBe(first)

  outside.remove()
  popover.remove()
})

test('#2806: PluginPanel preserves Blink focus transitions between controls and deliberate external clicks, while re-homing disabled blur', async () => {
  const canvas = document.createElement('div')
  canvas.tabIndex = 0
  document.body.append(canvas)
  const editor = {} as Editor
  await act(async () => {
    root.render(<PluginPanel editor={editor} onClose={() => {}} />)
  })
  const dialog = document.querySelector<HTMLElement>('[role="dialog"]')!
  const buttons = [...dialog.querySelectorAll<HTMLButtonElement>('button')].filter(b => !b.disabled)
  expect(buttons.length).toBeGreaterThanOrEqual(2)
  const [closeBtn, secondBtn] = buttons
  expect(document.activeElement).toBe(closeBtn)

  // Blink focus move Close -> Second button must stay on Second button
  await act(async () => { await simulateBlinkFocusMove(closeBtn, secondBtn) })
  expect(document.activeElement).toBe(secondBtn)

  // Deliberate click moving focus to external canvas must keep canvas focus
  await act(async () => { await simulateBlinkFocusMove(secondBtn, canvas) })
  expect(document.activeElement).toBe(canvas)

  // Disabling a focused control inside PluginPanel still re-homes to Close after macrotask
  await act(async () => {
    secondBtn.focus()
    secondBtn.blur()
    secondBtn.disabled = true
    secondBtn.dispatchEvent(new dom.window.FocusEvent('focusout', { bubbles: true, relatedTarget: null }))
    await new Promise(resolve => setTimeout(resolve, 0))
  })
  expect(document.activeElement).toBe(closeBtn)
  canvas.remove()
})

test('#2815: useNativeEditorMenu publishes setEditorMenuState (including copy-as-css) on non-macOS platforms', async () => {
  Object.defineProperty(dom.window.navigator, 'platform', { configurable: true, value: 'Win32' })
  Object.defineProperty(dom.window.navigator, 'userAgent', { configurable: true, value: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)' })
  const doc = blank('Win Menu Doc')
  const rect = node('rectangle', 0, 0, 80, 60)
  doc.nodes[rect.id] = rect
  doc.pages[0].children = [rect.id]
  const editor = new Editor(doc)
  const setEditorMenuState = vi.fn(async (_state: import('./desktop').DesktopEditorMenuState) => ({ status: 'ok' as const }))
  const desktop = { version: 1, setEditorMenuState } as unknown as import('./desktop').DesktopBridge
  function Host() {
    useNativeEditorMenu(editor, desktop, 'figma', true, true, true)
    return <div />
  }
  try {
    await act(async () => { root.render(<Host />) })
    expect(setEditorMenuState).toHaveBeenCalledTimes(1)
    expect(setEditorMenuState.mock.calls[0][0].enabled['copy-as-css']).toBe(false)
    expect(setEditorMenuState.mock.calls[0][0].enabled.copy).toBe(false)
    await act(async () => { editor.select([rect.id]) })
    expect(setEditorMenuState.mock.calls.at(-1)![0].enabled['copy-as-css']).toBe(true)
    expect(setEditorMenuState.mock.calls.at(-1)![0].enabled.copy).toBe(true)
  } finally {
    editor.dispose()
  }
})

// ---------------------------------------------------------------------------
// #2807: ExportPanel MP4/WebM Blob URL retention, FPS preservation, Sketch contrast
// ---------------------------------------------------------------------------

test('#2807: MP4/WebM export keeps download link and status across renders, invalidates on clip/fps/doc change, and preserves user FPS across clips', async () => {
  const PNG_HEADER = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0])
  const createdUrls: string[] = []
  const revokedUrls: string[] = []
  vi.spyOn(URL, 'createObjectURL').mockImplementation(() => {
    const url = `blob:motion-${createdUrls.length}`
    createdUrls.push(url)
    return url
  })
  vi.spyOn(URL, 'revokeObjectURL').mockImplementation((url: string) => {
    revokedUrls.push(url)
  })
  const encode = vi.fn(async (req: { format: 'mp4' | 'webm'; fps: number; frames: Uint8Array[] }) => ({
    status: 'ok' as const,
    bytes: new Uint8Array([0, 0, 0, 24, 102, 116, 121, 112]),
    mime: req.format === 'mp4' ? 'video/mp4' : 'video/webm',
    container: req.format,
  }))
  ;(dom.window as unknown as { coreDesktop?: unknown }).coreDesktop = {
    version: 1,
    videoEncode: {
      status: vi.fn(async () => ({ status: 'ok', available: true })),
      encode,
    },
  }
  const { KernelClient } = await import('./kernel/client')
  const renderSpy = vi.spyOn(KernelClient.prototype, 'render').mockResolvedValue({
    bytes: PNG_HEADER,
    width: 960,
    height: 540,
  } as never)
  vi.spyOn(KernelClient.prototype, 'dispose').mockImplementation(() => {})

  const doc = blank('Motion Doc')
  doc.schemaVersion = 40
  const pageId = doc.pages[0].id
  const rect = node('rectangle', 0, 0, 200, 120)
  doc.nodes[rect.id] = rect
  doc.pages[0].children = [rect.id]
  const clipAId = uid(), clipBId = uid(), clipLongId = uid()
  const p0 = { ...pose(rect), opacity: 0.2 }
  const p1 = { ...pose(rect), opacity: 1 }
  const track = (durationMs: number) => [{
    nodeId: rect.id,
    rotationTurns: 0,
    keyframes: [
      { timeMs: 0, value: p0, easing: { kind: 'linear' as const } },
      { timeMs: durationMs, value: p1, easing: { kind: 'linear' as const } },
    ],
  }]
  doc.animations = [
    { id: clipAId, name: 'Intro', pageId, delayMs: 0, durationMs: 1000, repeat: 'once', tracks: track(1000) },
    { id: clipBId, name: 'Outro', pageId, delayMs: 0, durationMs: 2000, repeat: 'once', tracks: track(2000) },
    { id: clipLongId, name: 'LongReel', pageId, delayMs: 0, durationMs: 15000, repeat: 'once', tracks: track(15000) },
  ]
  const editor = new Editor(doc)
  try {
    await act(async () => {
      root.render(<ExportPanel editor={editor} onClose={() => {}} />)
      await Promise.resolve()
      await Promise.resolve()
    })

    // Click MP4 while still-image format state remains 'png'
    const mp4Btn = [...document.querySelectorAll<HTMLButtonElement>('button')].find(b => b.textContent === 'MP4')!
    expect(mp4Btn).toBeDefined()
    await act(async () => {
      mp4Btn.click()
      await new Promise(resolve => setTimeout(resolve, 20))
    })

    expect(encode).toHaveBeenCalledTimes(1)
    expect(encode.mock.calls[0][0].format).toBe('mp4')
    expect(renderSpy).toHaveBeenCalled()

    // Trigger extra re-renders / microtasks — download link and status MUST NOT self-destruct!
    await act(async () => {
      await new Promise(resolve => setTimeout(resolve, 20))
    })
    const mp4Link = document.querySelector<HTMLAnchorElement>('.export-assets-grid a')
    expect(mp4Link).not.toBeNull()
    expect(mp4Link?.getAttribute('download')).toBe('Intro.mp4')
    expect(mp4Link?.getAttribute('href')).toBe('blob:motion-0')
    expect(revokedUrls).toEqual([])
    expect(document.querySelector('footer [role="status"]')?.textContent).toContain('MP4')

    // Click WebM — replaces previous MP4 URL and keeps WebM download link alive
    const webmBtn = [...document.querySelectorAll<HTMLButtonElement>('button')].find(b => b.textContent === 'WebM')!
    await act(async () => {
      webmBtn.click()
      await new Promise(resolve => setTimeout(resolve, 20))
    })
    const webmLink = document.querySelector<HTMLAnchorElement>('.export-assets-grid a')
    expect(webmLink?.getAttribute('download')).toBe('Intro.webm')
    expect(webmLink?.getAttribute('href')).toBe('blob:motion-1')
    expect(revokedUrls).toEqual(['blob:motion-0'])

    // User changes FPS to 30 -> invalidates stale 24fps WebM link & revokes its URL
    const fpsTrigger = () => document.querySelector<HTMLButtonElement>('button[aria-label="Video frame rate"]')!
    const chooseOption = async (label: string, value: string) => {
      await act(async () => { document.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`)!.click() })
      await act(async () => {
        document.querySelector<HTMLButtonElement>(`[role="listbox"][aria-label="${label}"] [role="option"][data-value="${value}"]`)!.click()
      })
    }
    expect(fpsTrigger().textContent).toContain('24 fps')
    await chooseOption('Video frame rate', '30')
    expect(document.querySelector('.export-assets-grid a')).toBeNull()
    expect(revokedUrls).toEqual(['blob:motion-0', 'blob:motion-1'])

    // Switching clip from Clip A (1s) -> Clip B (2s) MUST preserve user's chosen 30 fps!
    await chooseOption('Animation clip', clipBId)
    expect(fpsTrigger().textContent).toContain('30 fps')

    // Switching to LongReel (15s) stays within the current 1800-frame budget at 30 fps.
    await chooseOption('Animation clip', clipLongId)
    expect(fpsTrigger().textContent).toContain('30 fps')

    // Pure helper contract checks
    expect(defaultMotionFps(motionClipExportDurationMs(doc.animations[0]))).toBe(24)
    expect(resolveMotionFpsForClip(30, 2000, true)).toBe(30)
    expect(resolveMotionFpsForClip(30, 15000, true)).toBe(30)
    expect(resolveMotionFpsForClip(12, 1000, false)).toBe(24)
    expect(motionExportRequestKey({ documentId: 'd', page: 'p', version: 1, clipId: 'a', fps: 24 }))
      .not.toBe(motionExportRequestKey({ documentId: 'd', page: 'p', version: 1, clipId: 'b', fps: 24 }))
    expect(motionExportRequestKey({ documentId: 'd', page: 'p', version: 1, clipId: 'a', fps: 24 }))
      .not.toBe(motionExportRequestKey({ documentId: 'd', page: 'p', version: 1, clipId: 'a', fps: 30 }))
    expect(motionExportRequestKey({ documentId: 'd', page: 'p', version: 1, clipId: 'a', fps: 24 }))
      .not.toBe(exportRequestKey({
        kind: 'page', selection: [], page: 'p', documentId: 'd', version: 1, format: 'png',
        scales: [1], padding: '40', region: { x: '0', y: '0', width: '10', height: '10' },
        gamut: 'srgb', jpegQuality: 100, figmaTarget: 'document',
      }))
  } finally {
    editor.dispose()
  }
})

test('#2807: Sketch light modal .check-row and .export-artboard-grid .check-row tokens meet WCAG 4.5:1 contrast', () => {
  const css = readFileSync(new URL('./modal-system.css', import.meta.url), 'utf8')
  expect(css).toMatch(/:is\(\.modal-backdrop,\s*\.feature-backdrop\)\s*\.check-row\s*\{[^}]*color:\s*var\(--workspace-muted,\s*#5d6673\)/)
  expect(css).toMatch(/\.export-artboard-grid\s+\.check-row\s*\{[^}]*color:\s*var\(--workspace-text,\s*#1c212b\)/)
})

// ---------------------------------------------------------------------------
// #2808: All 6 LocalHome regressions
// ---------------------------------------------------------------------------

function makeEntries(): HomeEntry[] {
  return [
    { id: 'doc-1', name: 'OpenDesign.fd', revision: 1, updatedAt: Date.UTC(2026, 11, 13, 10, 0), deleted: false },
    { id: 'doc-2', name: 'Poster.sketch', revision: 2, updatedAt: Date.UTC(2026, 11, 13, 9, 0), deleted: false },
    { id: 'doc-3', name: 'Wireframe.fd', revision: 3, updatedAt: Date.UTC(2026, 11, 13, 8, 0), deleted: false },
    { id: 'doc-4', name: 'Icons.sketch', revision: 1, updatedAt: Date.UTC(2026, 11, 13, 7, 0), deleted: false },
    { id: 'doc-5', name: 'Hero.fig', revision: 1, updatedAt: Date.UTC(2026, 11, 13, 6, 0), deleted: false },
    { id: 'doc-6', name: 'Footer.fd', revision: 1, updatedAt: Date.UTC(2026, 11, 13, 5, 0), deleted: false },
  ]
}

test('#2808.1: batch trash fails closed atomically before deleting any item when currentId is selected, prunes selection on filter/single-delete, and Escape clears selection before leaving Home', async () => {
  let currentEntries = makeEntries()
  const trash = vi.fn(async (id: string) => {
    currentEntries = currentEntries.map(entry => entry.id === id ? { ...entry, deleted: true } : entry)
    return true
  })
  const source: HomeSource = {
    kind: 'desktop-workspace',
    currentId: 'doc-1',
    list: vi.fn(async () => currentEntries),
    open: vi.fn(async () => true),
    ops: { trash },
  }
  const onResume = vi.fn()
  await act(async () => {
    root.render(
      <LocalHome
        source={source}
        ready
        currentName="OpenDesign.fd"
        onResume={onResume}
        onNew={async () => true}
        onOpenFile={async () => 'pending'}
        onSettings={() => {}}
      />,
    )
    await Promise.resolve()
  })

  const box = (name: string) => document.querySelector<HTMLInputElement>(`[aria-label="Select ${name}"]`)!
  await act(async () => box('Poster.sketch').click())
  await act(async () => box('Wireframe.fd').click())
  await act(async () => box('OpenDesign.fd').click())
  expect(document.querySelector('.local-home-batch')?.textContent).toContain('3 selected')

  // Atomic rejection: MUST NOT delete Poster.sketch or Wireframe.fd before checking OpenDesign.fd!
  await act(async () => {
    document.querySelector<HTMLButtonElement>('.local-home-batch button')!.click()
    await Promise.resolve()
  })
  expect(trash).not.toHaveBeenCalled()
  expect(currentEntries.filter(e => !e.deleted)).toHaveLength(6)
  const status = document.querySelector('[role="status"]')?.textContent ?? ''
  expect(status).toContain('Close or switch to another design')
  expect(status).not.toContain('cancelled or did not finish')

  // Switching format filter to .sketch MUST prune hidden .fd selections immediately
  expect(document.querySelector('select[aria-label="File format"]')).toBeNull()
  const formatTrigger = document.querySelector<HTMLButtonElement>('button[aria-label="File format"]')!
  await act(async () => { formatTrigger.click() })
  const formatOption = document.querySelector<HTMLButtonElement>('[role="listbox"][aria-label="File format"] [role="option"][data-value="sketch"]')!
  expect(formatOption).not.toBeNull()
  await act(async () => { formatOption.click() })
  expect(document.querySelector('.local-home-batch')?.textContent).toContain('1 selected')

  // Single-card ... menu trash on a checked entry MUST prune it from selection
  const posterMenuBtn = document.querySelector<HTMLButtonElement>('[aria-label="Document actions · Poster.sketch"]')!
  await act(async () => posterMenuBtn.click())
  const trashMenuItem = [...document.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')].find(b => b.textContent === 'Move to trash')!
  await act(async () => {
    trashMenuItem.click()
    await Promise.resolve()
  })
  expect(trash).toHaveBeenCalledExactlyOnceWith('doc-2', 2)
  expect(document.querySelector('.local-home-batch')).toBeNull()

  // Selecting an entry and pressing Escape clears selection FIRST without leaving Home
  await act(async () => box('Icons.sketch').click())
  expect(document.querySelector('.local-home-batch')?.textContent).toContain('1 selected')
  await act(async () => {
    document.querySelector('.local-home')!.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))
  })
  expect(document.querySelector('.local-home-batch')).toBeNull()
  expect(onResume).not.toHaveBeenCalled()
})

test('#2808.2: new-folder resets folderCommit after Enter/Escape so subsequent blur commits and closes input, and tab switch clears folderDraft', async () => {
  const source: HomeSource = { kind: 'web-local', list: vi.fn(async () => makeEntries()), open: vi.fn(async () => true) }
  const onResume = vi.fn()
  await act(async () => {
    root.render(
      <LocalHome source={source} ready currentName="OpenDesign.fd" onResume={onResume} onNew={async () => true} onOpenFile={async () => 'pending'} onSettings={() => {}} />,
    )
    await Promise.resolve()
  })

  const navBtn = (section: string) => document.querySelector<HTMLButtonElement>(`[data-home-section="${section}"]`)!
  const newFolderBtn = () => [...document.querySelectorAll<HTMLButtonElement>('.local-home-folder-create button')][0]
  const folderInput = () => document.querySelector<HTMLInputElement>('[aria-label="Folder name"]')

  await act(async () => navBtn('projects').click())

  // 1. Create via Enter (unmounts input without blur)
  await act(async () => newFolderBtn().click())
  await act(async () => {
    setFieldValue(folderInput()!, 'AlphaByEnter')
    folderInput()!.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }))
  })
  expect(folderInput()).toBeNull()
  expect(document.querySelector('.local-home-folders')?.textContent).toContain('AlphaByEnter')

  // 2. Create via Blur right after Enter-commit — MUST commit & close input (not get stuck!)
  await act(async () => newFolderBtn().click())
  await act(async () => {
    setFieldValue(folderInput()!, 'BetaByBlur')
    folderInput()!.dispatchEvent(new dom.window.FocusEvent('blur', { bubbles: false }))
    folderInput()?.blur()
  })
  expect(folderInput()).toBeNull()
  expect(newFolderBtn()).toBeDefined()
  expect(document.querySelector('.local-home-folders')?.textContent).toContain('BetaByBlur')

  // 3. Cancel via Escape, then create via Blur — MUST also commit & close input
  await act(async () => newFolderBtn().click())
  await act(async () => {
    setFieldValue(folderInput()!, 'Cancelled')
    folderInput()!.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))
  })
  expect(document.querySelector('.local-home-folders')?.textContent).not.toContain('Cancelled')
  await act(async () => newFolderBtn().click())
  await act(async () => {
    setFieldValue(folderInput()!, 'GammaByBlur')
    folderInput()!.blur()
  })
  expect(folderInput()).toBeNull()
  expect(document.querySelector('.local-home-folders')?.textContent).toContain('GammaByBlur')

  // 4. Leaving folderDraft open and switching to Recents clears folderDraft.
  // Escape no longer resumes the editor from Home (#3064): Home stays mounted.
  await act(async () => newFolderBtn().click())
  expect(folderInput()).not.toBeNull()
  await act(async () => navBtn('recent').click())
  expect(folderInput()).toBeNull()
  await act(async () => {
    document.querySelector('.local-home')!.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))
  })
  expect(document.querySelector('.local-home')).not.toBeNull()
  expect(onResume).not.toHaveBeenCalled()
})

test('#2808.3: card context and button menus clamp cleanly within all four viewport edges', async () => {
  // Pure clamping check matching #2808 reported coordinates: cursor (760, 563.6) in 800×640 with 148×559 menu
  const clamped = clampFloatingMenuPosition({
    anchorX: 760, anchorY: 563.6, menuWidth: 148, menuHeight: 559, viewportWidth: 800, viewportHeight: 640,
  })
  expect(clamped.left).toBeGreaterThanOrEqual(8)
  expect(clamped.left + 148).toBeLessThanOrEqual(800 - 8)
  expect(clamped.top).toBeGreaterThanOrEqual(8)
  expect(clamped.top + 559).toBeLessThanOrEqual(640 - 8)

  // Oversized menu taller than viewport gets capped maxHeight instead of clipping off-screen
  const tall = clampFloatingMenuPosition({
    anchorX: 780, anchorY: 600, menuWidth: 180, menuHeight: 900, viewportWidth: 800, viewportHeight: 640,
  })
  expect(tall.top).toBe(8)
  expect(tall.maxHeight).toBe(624)

  // Mounted LocalHome clamping for right-click near bottom-right corner
  Object.defineProperty(dom.window, 'innerWidth', { configurable: true, value: 800 })
  Object.defineProperty(dom.window, 'innerHeight', { configurable: true, value: 640 })
  const origRect = dom.window.HTMLElement.prototype.getBoundingClientRect
  vi.spyOn(dom.window.HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
    if (this.classList.contains('local-home-entry-actions')) {
      return { left: 760, top: 563.6, right: 908, bottom: 1122.6, width: 148, height: 559, x: 760, y: 563.6, toJSON() {} } as DOMRect
    }
    if (this.classList.contains('local-home-entry-menu')) {
      return { left: 740, top: 560, right: 768, bottom: 588, width: 28, height: 28, x: 740, y: 560, toJSON() {} } as DOMRect
    }
    return origRect.call(this)
  })

  const source: HomeSource = { kind: 'web-local', list: vi.fn(async () => makeEntries()), open: vi.fn(async () => true), ops: { duplicate: vi.fn(async () => true) } }
  await act(async () => {
    root.render(
      <LocalHome source={source} ready currentName="OpenDesign.fd" onResume={() => {}} onNew={async () => true} onOpenFile={async () => 'pending'} onSettings={() => {}} />,
    )
    await Promise.resolve()
  })

  const entry = document.querySelector('.local-home-entry')!
  await act(async () => {
    entry.dispatchEvent(new dom.window.MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 760, clientY: 563.6 }))
  })
  const cursorMenu = document.querySelector<HTMLElement>('[role="menu"]')!
  expect(parseFloat(cursorMenu.style.left) + 148).toBeLessThanOrEqual(792)
  expect(parseFloat(cursorMenu.style.top) + 559).toBeLessThanOrEqual(632)

  // Button-anchored menu overflowing bottom-right switches to fixed clamped coordinates
  const triggerBtn = document.querySelector<HTMLButtonElement>('.local-home-entry-menu')!
  await act(async () => triggerBtn.click())
  const btnMenu = document.querySelector<HTMLElement>('[role="menu"]')!
  expect(btnMenu.style.position).toBe('fixed')
  expect(parseFloat(btnMenu.style.left) + 148).toBeLessThanOrEqual(792)
  expect(parseFloat(btnMenu.style.top) + 559).toBeLessThanOrEqual(632)
})

test('#2808.4: switching to Templates or Libraries clears stale search query, keeps search & Cmd+/ working, and renders an empty message on 0 matches', async () => {
  const source: HomeSource = { kind: 'web-local', list: vi.fn(async () => makeEntries()), open: vi.fn(async () => true) }
  await act(async () => {
    root.render(
      <LocalHome
        source={source}
        ready
        currentName="OpenDesign.fd"
        libraries={[{ id: 'lib-1', name: 'Design System Kit' }]}
        onResume={() => {}}
        onNew={async () => true}
        onOpenFile={async () => 'pending'}
        onCreateTemplate={async () => true}
        onSettings={() => {}}
      />,
    )
    await Promise.resolve()
  })

  const search = () => document.querySelector<HTMLInputElement>('[aria-label="Search recent designs"]')
  await act(async () => setFieldValue(search()!, 'zzz-no-match'))
  expect(document.querySelectorAll('.local-home-file')).toHaveLength(0)

  // Switch to Templates -> stale query is cleared so all starter templates are visible
  await act(async () => document.querySelector<HTMLButtonElement>('[data-home-section="templates"]')!.click())
  expect(search()?.value).toBe('')
  expect(document.querySelectorAll('[data-home-template]').length).toBeGreaterThan(0)

  // Filtering inside Templates with no match shows empty message (never a blank empty container)
  await act(async () => setFieldValue(search()!, 'zzz-template-miss'))
  expect(document.querySelectorAll('[data-home-template]')).toHaveLength(0)
  expect(document.querySelector('.local-home-templates .local-home-empty')?.textContent).toBe('No matching designs.')

  // Switch to Libraries -> stale query is cleared and libraries appear
  await act(async () => document.querySelector<HTMLButtonElement>('[data-home-section="libraries"]')!.click())
  expect(search()?.value).toBe('')
  expect(document.querySelector('.local-home-libraries')?.textContent).toContain('Design System Kit')

  // Filtering inside Libraries with no match shows empty message
  await act(async () => setFieldValue(search()!, 'zzz-lib-miss'))
  expect(document.querySelector('.local-home-libraries .local-home-empty')?.textContent).toBe('No matching designs.')
})

test('#2808.5: Shift-click range selection resets shift.current so subsequent Space toggle selects only the focused item', async () => {
  const source: HomeSource = { kind: 'web-local', list: vi.fn(async () => makeEntries()), open: vi.fn(async () => true) }
  await act(async () => {
    root.render(
      <LocalHome source={source} ready currentName="OpenDesign.fd" onResume={() => {}} onNew={async () => true} onOpenFile={async () => 'pending'} onSettings={() => {}} />,
    )
    await Promise.resolve()
  })

  const boxes = [...document.querySelectorAll<HTMLInputElement>('.local-home-select')]
  expect(boxes).toHaveLength(6)

  // Check #0
  await act(async () => {
    boxes[0].dispatchEvent(new dom.window.MouseEvent('mousedown', { bubbles: true, shiftKey: false }))
    boxes[0].click()
  })
  // Shift-click #2 -> selects #0, #1, #2
  await act(async () => {
    boxes[2].dispatchEvent(new dom.window.MouseEvent('mousedown', { bubbles: true, shiftKey: true }))
    boxes[2].click()
  })
  expect(boxes.map(b => b.checked)).toEqual([true, true, true, false, false, false])

  // Space toggle on #5 WITHOUT Shift -> MUST NOT range-select #3 and #4!
  await act(async () => {
    boxes[5].focus()
    boxes[5].dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: ' ', shiftKey: false, bubbles: true }))
    boxes[5].click()
  })
  expect(boxes.map(b => b.checked)).toEqual([true, true, true, false, false, true])
})

test('#2808.6: timestamps follow active interface locale and local-home.css fixes narrow wrap, list layout overlap, and new control styles', async () => {
  const ts = Date.UTC(2026, 11, 13, 10, 30)
  const source: HomeSource = {
    kind: 'web-local',
    list: vi.fn(async () => [{ id: 't1', name: 'LocaleDoc', revision: 1, updatedAt: ts, deleted: false }]),
    open: vi.fn(async () => true),
  }
  await act(async () => {
    root.render(
      <LocalHome source={source} ready currentName="LocaleDoc" onResume={() => {}} onNew={async () => true} onOpenFile={async () => 'pending'} onSettings={() => {}} />,
    )
    await Promise.resolve()
  })

  const enExpected = new Date(ts).toLocaleString('en-US')
  expect(document.querySelector('.local-home-file small')?.textContent).toContain(enExpected)

  await act(async () => { interfacePreference.set({ locale: 'zh-CN' }) })
  const zhExpected = new Date(ts).toLocaleString('zh-CN')
  expect(document.querySelector('.local-home-file small')?.textContent).toContain(zhExpected)

  const css = readFileSync(new URL('./local-home.css', import.meta.url), 'utf8')
  expect(css).toMatch(/@media\(max-width:700px\)\{[^\n]*\.local-home-sidebar nav\{display:flex;flex-wrap:wrap/)
  expect(css).toMatch(/\.local-home-files\.list \.local-home-select \{ position: static;/)
  expect(css).toMatch(/\.local-home-files\.list \.local-home-entry-menu \{ position: static;/)
  expect(css).toMatch(/\.local-home-folder > button:not\(:first-child\) \{[^}]*border: 1px solid var\(--workspace-border\)/)
  expect(css).toMatch(/\.local-home-libraries \.local-home-folder \{[^}]*border: 1px solid var\(--workspace-border\)/)
  expect(css).toMatch(/\.local-home-batch \.app-select > \.app-select-trigger \{[^}]*border: 1px solid var\(--workspace-border\)/)
})
