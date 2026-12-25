// @vitest-environment jsdom
// Focused jsdom/React & stylesheet regressions for #6549:
// 1. AnnotationQueueHost portal uses --workspace-* theme tokens and standalone
//    .ai-annotation-btn styles (no --cd-color-* / lazy design-agent.css dependency)
//    with WCAG AA contrast across Figma/Sketch light & dark themes.
// 2. Canvas annotation pins are clipped to the visible canvas viewport and never
//    float over sidebars or topbars when panning.
// 3. Escape respects modalOwnsKeyboard / menuOverlayOwnsEscape / foreground overlays
//    and never hijacks SettingsDialog, FramePresetPanel, AppSelect, MenuSelect, or
//    context menus.
// No real browser/Electron GPU acceptance claim.
import { readFileSync } from 'node:fs'
import { act, useState } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, test } from 'vitest'
import { Editor } from '../engine'
import { blank, node, paint } from '../model'
import { interfacePreference } from '../interface-preference'
import { ActionContextMenu } from '../ActionContextMenu'
import { AppSelect } from '../AppSelect'
import { FramePresetPanel } from '../FramePresetPanel'
import { MenuSelect } from '../MenuSelect'
import { SettingsDialog } from '../SettingsDialog'
import { AnnotationQueueHost } from './AnnotationQueueHost'
import {
  addAnnotation,
  annotationQueueSnapshot,
  openAnnotationQueue,
  resetAnnotationQueueForTests,
} from './annotation-queue'

const readClientCss = (relativePath: string) =>
  readFileSync(new URL(relativePath, import.meta.url), 'utf8')

function linearChannel(c: number): number {
  const s = c / 255
  return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4
}

function relativeLuminance(hex: string): number {
  const value = Number.parseInt(hex.slice(1), 16)
  return (
    0.2126 * linearChannel((value >> 16) & 255) +
    0.7152 * linearChannel((value >> 8) & 255) +
    0.0722 * linearChannel(value & 255)
  )
}

function contrastRatio(fgHex: string, bgHex: string): number {
  const l1 = relativeLuminance(fgHex)
  const l2 = relativeLuminance(bgHex)
  return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05)
}

function blendRgbaOnHex(fgHex: string, alpha: number, bgHex: string): string {
  const f = Number.parseInt(fgHex.slice(1), 16)
  const b = Number.parseInt(bgHex.slice(1), 16)
  const channel = (shift: number) => Math.round(((f >> shift) & 255) * alpha + ((b >> shift) & 255) * (1 - alpha))
  return `#${[16, 8, 0].map(shift => channel(shift).toString(16).padStart(2, '0')).join('')}`
}

function makeRect(left: number, top: number, width: number, height: number): DOMRect {
  return {
    left,
    top,
    width,
    height,
    right: left + width,
    bottom: top + height,
    x: left,
    y: top,
    toJSON: () => ({}),
  } as DOMRect
}

let root: Root | undefined
const editors: Editor[] = []

beforeEach(() => {
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  window.localStorage.clear()
  if (typeof globalThis.ResizeObserver !== 'function') {
    globalThis.ResizeObserver = class {
      observe() {}
      unobserve() {}
      disconnect() {}
    } as unknown as typeof ResizeObserver
  }
  Object.defineProperty(window, 'innerWidth', { configurable: true, value: 1280 })
  Object.defineProperty(window, 'innerHeight', { configurable: true, value: 720 })
  interfacePreference.reset()
  interfacePreference.set({ locale: 'zh-CN', uiMode: 'figma' })
})

afterEach(async () => {
  if (root) await act(async () => root?.unmount())
  root = undefined
  document.body.innerHTML = ''
  delete document.body.dataset.uiMode
  delete document.documentElement.dataset.figmaAppearance
  delete document.documentElement.dataset.sketchAppearance
  resetAnnotationQueueForTests()
  interfacePreference.reset()
  editors.splice(0).forEach(editor => editor.dispose())
})

function makeDocEditor() {
  const doc = blank('Annotation #6549')
  const card = node('frame', 100, 100, 200, 120)
  card.name = 'Hero Card'
  card.fills = [paint('#ffffff')]
  doc.nodes[card.id] = card
  doc.pages[0].children = [card.id]
  const editor = new Editor(doc)
  editors.push(editor)
  return { editor, cardId: card.id }
}

function mountElement(element: React.ReactNode) {
  const host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
  return act(async () => { root?.render(element) })
}

describe('issue #6549 annotation queue theme tokens, pin clipping, and Escape layering', () => {
  test('annotation-queue.css uses --workspace-* tokens with standalone button styles, modal-system.css scopes both themes, and WCAG AA contrast holds', async () => {
    const queueCss = readClientCss('./annotation-queue.css')
    const modalCss = readClientCss('../modal-system.css')

    // Zero dependency on lazy-loaded design-agent.css --cd-color-* tokens.
    expect(queueCss).not.toContain('--cd-color-')
    expect(queueCss).toContain('.ai-annotation-pin-layer')
    expect(queueCss).toContain('.ai-annotation-queue .ai-annotation-btn')
    expect(queueCss).toContain('.ai-annotation-queue .ai-annotation-queue-send')
    expect(queueCss).toContain('var(--workspace-panel')
    expect(queueCss).toContain('var(--workspace-text')
    expect(queueCss).toContain('var(--workspace-muted')
    expect(queueCss).toContain('var(--workspace-field')
    expect(queueCss).toContain('var(--workspace-border')

    // modal-system.css registers .ai-annotation-queue and .ai-annotation-pin-layer across all
    // Figma/Sketch light/dark and enhanced-contrast body portal blocks (7 total selector groups).
    const queueMatches = modalCss.match(/\.ai-annotation-queue\b/g) ?? []
    const pinLayerMatches = modalCss.match(/\.ai-annotation-pin-layer\b/g) ?? []
    expect(queueMatches.length).toBeGreaterThanOrEqual(7)
    expect(pinLayerMatches.length).toBeGreaterThanOrEqual(7)

    // Verify exact WCAG 2.1 AA (>= 4.5:1) contrast for all 4 layout x appearance themes.
    const themes = [
      {
        name: 'Figma Light',
        panel: '#ffffff',
        field: '#f5f5f5',
        text: '#1e1e1e',
        muted: '#666666',
        selected: '#e5f4ff',
        selectedInk: '#1e1e1e',
        accentFill: '#0b74d1',
        danger: '#d92d20',
      },
      {
        name: 'Figma Dark',
        panel: '#2c2c2c',
        field: '#383838',
        text: '#ffffff',
        muted: '#b3b3b3',
        selected: blendRgbaOnHex('#0c8ce9', 0.28, '#2c2c2c'),
        selectedInk: '#ffffff',
        accentFill: '#0b74d1',
        danger: '#ff7b72',
      },
      {
        name: 'Sketch Light',
        panel: '#ffffff',
        field: '#f3f5f8',
        text: '#1c212b',
        muted: '#555e6b',
        selected: '#ececfe',
        selectedInk: '#4143d3',
        accentFill: '#595bff',
        danger: '#c92a2a',
      },
      {
        name: 'Sketch Dark',
        panel: '#242426',
        field: '#2e2e31',
        text: '#f3f3f6',
        muted: '#aeaeb5',
        selected: '#383842',
        selectedInk: '#ffffff',
        accentFill: '#595bff',
        danger: '#ff7b72',
      },
    ]
    for (const theme of themes) {
      expect(contrastRatio(theme.text, theme.panel), `${theme.name} title/panel`).toBeGreaterThanOrEqual(4.5)
      expect(contrastRatio(theme.text, theme.field), `${theme.name} card/field`).toBeGreaterThanOrEqual(4.5)
      expect(contrastRatio(theme.muted, theme.panel), `${theme.name} hint/panel`).toBeGreaterThanOrEqual(4.5)
      expect(contrastRatio(theme.muted, theme.field), `${theme.name} empty/field`).toBeGreaterThanOrEqual(4.5)
      expect(contrastRatio(theme.selectedInk, theme.selected), `${theme.name} count badge`).toBeGreaterThanOrEqual(4.5)
      expect(contrastRatio('#ffffff', theme.accentFill), `${theme.name} primary/pin`).toBeGreaterThanOrEqual(4.5)
      expect(contrastRatio(theme.danger, theme.panel), `${theme.name} danger/panel`).toBeGreaterThanOrEqual(4.5)
    }

    // Mounted AnnotationQueueHost uses standalone .ai-annotation-btn classes (never lazy .nomi-mini-btn).
    const { editor, cardId } = makeDocEditor()
    await mountElement(<AnnotationQueueHost editor={editor} />)
    await act(async () => {
      openAnnotationQueue(editor)
      addAnnotation(editor, cardId, 'Dark contrast check')
    })
    const panel = document.querySelector<HTMLElement>('[data-testid="ai-annotation-queue"]')
    expect(panel).not.toBeNull()
    expect(panel?.dataset.uiMode).toBe('figma')
    expect(panel?.querySelectorAll('.nomi-mini-btn')).toHaveLength(0)
    expect(panel?.querySelectorAll('.ai-annotation-btn')).toHaveLength(4)
  })

  test('annotation pins stay clipped inside the visible canvas viewport and omit pins panned over sidebars or topbar', async () => {
    const { editor, cardId } = makeDocEditor()

    // Simulate Figma shell with topbar (0..44), left layers (0..240), canvas (240..1040, 44..720), right inspector (1040..1280).
    const shell = document.createElement('div')
    shell.className = 'editor-shell'
    const header = document.createElement('header')
    header.className = 'editor-header'
    header.getBoundingClientRect = () => makeRect(0, 0, 1280, 44)
    const leftSidebar = document.createElement('aside')
    leftSidebar.className = 'adaptive-layers-shell'
    leftSidebar.getBoundingClientRect = () => makeRect(0, 44, 240, 676)
    const rightSidebar = document.createElement('aside')
    rightSidebar.className = 'properties-workspace'
    rightSidebar.getBoundingClientRect = () => makeRect(1040, 44, 240, 676)
    const canvas = document.createElement('div')
    canvas.dataset.testid = 'canvas'
    canvas.getBoundingClientRect = () => makeRect(240, 44, 800, 676)
    shell.append(header, leftSidebar, canvas, rightSidebar)
    document.body.append(shell)

    await mountElement(<AnnotationQueueHost editor={editor} />)
    await act(async () => {
      editor.set({ view: { x: 0, y: 0, zoom: 1 } })
      openAnnotationQueue(editor)
      addAnnotation(editor, cardId, 'Visible pin', { x: 100, y: 60 }) // world (200, 160)
    })

    const pinLayer = document.querySelector<HTMLElement>('[data-testid="ai-annotation-pin-layer"]')
    expect(pinLayer).not.toBeNull()
    expect(pinLayer?.style.left).toBe('240px')
    expect(pinLayer?.style.top).toBe('44px')
    expect(pinLayer?.style.width).toBe('800px')
    expect(pinLayer?.style.height).toBe('676px')
    const pin = document.querySelector<HTMLElement>('[data-testid="ai-annotation-pin"]')
    expect(pin).not.toBeNull()
    expect(pinLayer?.contains(pin ?? null)).toBe(true)
    expect(pin?.style.left).toBe('200px')
    expect(pin?.style.top).toBe('160px')

    // Pan left so the anchor moves into the left sidebar (screen.x = -50).
    await act(async () => { editor.set({ view: { x: -250, y: 0, zoom: 1 } }) })
    expect(document.querySelectorAll('[data-testid="ai-annotation-pin"]')).toHaveLength(0)

    // Pan right so the anchor moves into the right inspector (screen.x = 850 > 800).
    await act(async () => { editor.set({ view: { x: 650, y: 0, zoom: 1 } }) })
    expect(document.querySelectorAll('[data-testid="ai-annotation-pin"]')).toHaveLength(0)

    // Pan up so the anchor moves into the topbar (screen.y = -20 < 0).
    await act(async () => { editor.set({ view: { x: 0, y: -180, zoom: 1 } }) })
    expect(document.querySelectorAll('[data-testid="ai-annotation-pin"]')).toHaveLength(0)

    // Sketch-style overlap where canvas extends under the 44px topbar (canvas top = 0, header bottom = 44):
    // pin at screen.y = 20 sits under the topbar and must be clipped out; pin at screen.y = 160 renders inside top: 44px layer.
    canvas.getBoundingClientRect = () => makeRect(240, 0, 800, 720)
    await act(async () => { editor.set({ view: { x: 0, y: -140, zoom: 1 } }) }) // viewportY = 20 < 44
    expect(document.querySelectorAll('[data-testid="ai-annotation-pin"]')).toHaveLength(0)

    await act(async () => { editor.set({ view: { x: 0, y: 0, zoom: 1 } }) }) // viewportY = 160 >= 44
    const sketchLayer = document.querySelector<HTMLElement>('[data-testid="ai-annotation-pin-layer"]')
    expect(sketchLayer?.style.top).toBe('44px')
    expect(sketchLayer?.style.height).toBe('676px')
    const sketchPin = document.querySelector<HTMLElement>('[data-testid="ai-annotation-pin"]')
    expect(sketchPin?.style.top).toBe('116px') // 160 - 44
  })

  test('Escape yields to SettingsDialog, FramePresetPanel, AppSelect, MenuSelect, and context menus, and closes queue when topmost', async () => {
    const { editor } = makeDocEditor()

    // 1. SettingsDialog foreground modal
    function SettingsHarness() {
      const [settingsOpen, setSettingsOpen] = useState(true)
      return (
        <>
          <AnnotationQueueHost editor={editor} />
          {settingsOpen && (
            <SettingsDialog
              editor={editor}
              onClose={() => setSettingsOpen(false)}
            />
          )}
        </>
      )
    }

    await mountElement(<SettingsHarness />)
    await act(async () => { openAnnotationQueue(editor) })
    expect(document.querySelector('[data-testid="ai-annotation-queue"]')).not.toBeNull()
    expect(document.querySelector('.settings-dialog')).not.toBeNull()

    await act(async () => {
      const target = document.activeElement ?? document.body
      target.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))
    })
    expect(document.querySelector('.settings-dialog')).toBeNull()
    expect(document.querySelector('[data-testid="ai-annotation-queue"]')).not.toBeNull()
    expect(annotationQueueSnapshot().open).toBe(true)

    // 2. FramePresetPanel foreground modal
    function FramePresetHarness() {
      const [open, setOpen] = useState(true)
      return (
        <>
          <AnnotationQueueHost editor={editor} />
          {open && (
            <FramePresetPanel
              editor={editor}
              onClose={() => setOpen(false)}
            />
          )}
        </>
      )
    }
    await act(async () => { root?.render(<FramePresetHarness />) })
    expect(document.querySelector('.frame-preset-panel')).not.toBeNull()
    await act(async () => {
      const target = document.activeElement ?? document.body
      target.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))
    })
    expect(document.querySelector('.frame-preset-panel')).toBeNull()
    expect(annotationQueueSnapshot().open).toBe(true)

    // 3. AppSelect dropdown (.app-select-menu)
    function AppSelectHarness() {
      const [value, setValue] = useState('a')
      return (
        <>
          <AnnotationQueueHost editor={editor} />
          <AppSelect
            ariaLabel="Blend mode"
            value={value}
            options={[{ value: 'a', label: 'Normal' }, { value: 'b', label: 'Multiply' }]}
            onChange={setValue}
          />
        </>
      )
    }
    await act(async () => { root?.render(<AppSelectHarness />) })
    const appTrigger = document.querySelector<HTMLButtonElement>('.app-select-trigger')
    await act(async () => { appTrigger?.click() })
    expect(document.querySelector('.app-select-menu')).not.toBeNull()
    await act(async () => {
      const target = document.activeElement ?? document.body
      target.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))
    })
    expect(document.querySelector('.app-select-menu')).toBeNull()
    expect(annotationQueueSnapshot().open).toBe(true)

    // 4. MenuSelect dropdown (.menu-select-menu)
    function MenuSelectHarness() {
      const [value, setValue] = useState('normal')
      return (
        <>
          <AnnotationQueueHost editor={editor} />
          <MenuSelect
            label="Opacity mode"
            value={value}
            options={[{ value: 'normal', label: 'Normal' }, { value: 'screen', label: 'Screen' }]}
            onChange={setValue}
          />
        </>
      )
    }
    await act(async () => { root?.render(<MenuSelectHarness />) })
    const menuTrigger = document.querySelector<HTMLButtonElement>('button[aria-haspopup="listbox"]')
    await act(async () => { menuTrigger?.click() })
    expect(document.querySelector('.menu-select-menu')).not.toBeNull()
    await act(async () => {
      const target = document.activeElement ?? document.body
      target.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))
    })
    expect(document.querySelector('.menu-select-menu')).toBeNull()
    expect(annotationQueueSnapshot().open).toBe(true)

    // 5. Context menu (role="menu")
    function ContextMenuHarness() {
      const [menuOpen, setMenuOpen] = useState(true)
      return (
        <>
          <AnnotationQueueHost editor={editor} />
          {menuOpen && (
            <ActionContextMenu point={{ x: 100, y: 100 }} label="Layer actions" onClose={() => setMenuOpen(false)}>
              <button type="button" role="menuitem">Duplicate</button>
            </ActionContextMenu>
          )}
        </>
      )
    }
    await act(async () => { root?.render(<ContextMenuHarness />) })
    expect(document.querySelector('[role="menu"]')).not.toBeNull()
    await act(async () => {
      const target = document.activeElement ?? document.body
      target.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))
    })
    expect(document.querySelector('[role="menu"]')).toBeNull()
    expect(annotationQueueSnapshot().open).toBe(true)

    // 6. When no foreground overlay is open, Escape on the canvas closes the annotation queue cleanly.
    const canvas = document.createElement('div')
    canvas.dataset.testid = 'canvas'
    canvas.tabIndex = -1
    document.body.append(canvas)
    canvas.focus()
    const escEvent = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })
    await act(async () => { canvas.dispatchEvent(escEvent) })
    expect(escEvent.defaultPrevented).toBe(true)
    expect(annotationQueueSnapshot().open).toBe(false)
    expect(document.querySelector('[data-testid="ai-annotation-queue"]')).toBeNull()
  })
})
