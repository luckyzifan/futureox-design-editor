// Regression tests for Issues #2795, #2796, #2797, #2798, and #2799 (jsdom + real Editor/WASM).
// Covers Electron AI dock & popovers (#2795), inspector/effect overlap & contrast (#2796, #2797),
// narrow-window & dual-layout popover clipping (#2798), and topbar/tabs/inspector/context-menu interactions (#2799).
// Scope note: Vitest/jsdom unit & component verification; does NOT claim real-GPU Electron GUI acceptance.

// @ts-expect-error jsdom is a test-only runtime dependency.
import { JSDOM } from 'jsdom'
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'

const bootstrapDom = await vi.hoisted(async () => {
  // @ts-expect-error jsdom is a test-only runtime dependency.
  const { JSDOM: BootDom } = await import('jsdom')
  const initial = new BootDom('<!doctype html><html><body></body></html>')
  for (const name of ['window', 'document', 'navigator'])
    vi.stubGlobal(name, name === 'window' ? initial.window : initial.window[name])
  return initial
})
bootstrapDom.window.close()

import { Editor } from './engine'
import { blank, node, paint } from './model'
import { interfacePreference } from './interface-preference'
import { ContextUsageRing } from './design-ai/ContextUsageRing'
import { ModelPickerPopover, type PickerProvider } from './design-ai/ModelPickerPopover'
import { AgentSettings, type AgentSettingsSectionId } from './design-ai/AgentSettings'
import DesignAgentPanel from './design-ai/DesignAgentPanel'
import { StrokeProfilePanel } from './StrokeProfilePanel'
import { VectorBrushPanel } from './VectorBrushPanel'
import { Inspector } from './Inspector'
import { RenderProfilePanel } from './RenderProfilePanel'
import { GpuMemoryPanel } from './GpuMemoryPanel'
import { SketchGridSettingsDialog } from './SketchGridSettingsDialog'
import { requestSketchGridDialog } from './sketch-canvas-grids'
import { ViewControls } from './ViewControls'
import { DesignToolbar } from './EditorChrome'
import { WorkspaceTabs } from './WorkspaceTabs'
import { LocalWindowControl } from './LocalWindows'
import { CanvasContextMenu } from './CanvasContextMenu'
import { DesktopSession, type WorkspaceTab } from './desktop-session'
import type { DesktopBridge, DesktopResult } from './desktop'
import { getAgentDock, openAgentDock, setAgentDockOpen } from './design-ai/design-agent-dock'

const srcDir = resolve(import.meta.dirname)
const readSrc = (rel: string) => readFileSync(resolve(srcDir, rel), 'utf8')

let dom: JSDOM
let mount: HTMLDivElement
let root: Root

function installGlobals(next: JSDOM) {
  const names = [
    'window', 'document', 'navigator', 'Element', 'HTMLElement', 'HTMLButtonElement',
    'HTMLDetailsElement', 'FileReader', 'File', 'Blob', 'HTMLInputElement', 'HTMLSelectElement', 'HTMLTextAreaElement',
    'SVGElement', 'Node', 'Event', 'KeyboardEvent', 'MouseEvent', 'PointerEvent',
    'CustomEvent', 'MutationObserver', 'getComputedStyle', 'requestAnimationFrame',
    'cancelAnimationFrame', 'localStorage', 'sessionStorage', 'DOMRect',
  ] as const
  for (const name of names) {
    if (name === 'window') vi.stubGlobal('window', next.window)
    else if (name in next.window) vi.stubGlobal(name, (next.window as unknown as Record<string, unknown>)[name])
  }
  vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => { cb(0); return 1 })
  vi.stubGlobal('cancelAnimationFrame', () => {})
  if (!next.window.HTMLElement.prototype.scrollTo) {
    next.window.HTMLElement.prototype.scrollTo = () => {}
  }
  if (!('ResizeObserver' in next.window)) {
    class StubResizeObserver {
      observe() {}
      unobserve() {}
      disconnect() {}
    }
    vi.stubGlobal('ResizeObserver', StubResizeObserver)
    ;(next.window as unknown as Record<string, unknown>).ResizeObserver = StubResizeObserver
  }
  ;(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true
}

function render(element: React.ReactElement) {
  act(() => { root.render(element) })
}

beforeEach(() => {
  dom = new JSDOM('<!doctype html><html><body><div id="mount"></div></body></html>', {
    url: 'http://localhost/',
    pretendToBeVisual: true,
  })
  installGlobals(dom)
  mount = dom.window.document.getElementById('mount') as HTMLDivElement
  root = createRoot(mount)
  interfacePreference.set({ locale: 'en', uiMode: 'figma', sketchAppearance: 'light' })
  setAgentDockOpen(false)
})

afterEach(() => {
  act(() => { root.unmount() })
  setAgentDockOpen(false)
  dom.window.close()
  vi.restoreAllMocks()
})

// ============================================================================
// Issue #2795: Electron AI Assistant dock, popovers, English chrome & contrast
// ============================================================================
describe('#2795 Electron AI Assistant dock, popovers, English chrome & dark contrast', () => {
  const providers: PickerProvider[] = [
    {
      id: 'p1',
      name: 'OpenAI',
      kind: 'api',
      model: 'gpt-4o',
      preset_id: 'openai',
      models: ['gpt-4o', 'o3-mini'],
      active: true,
    },
  ]

  test('2795.1 Sketch docked AI CSS hides .properties-content:has(> .inspector) when .design-agent-open is active', () => {
    const sketchCss = readSrc('sketch-workspace.css')
    expect(sketchCss).toMatch(/&:not\(\.design-agent-open\)\s+\.properties-content:has\(>\s*\.inspector\)/)
    expect(sketchCss).toMatch(/\.editor-shell\[data-ui-mode="sketch"\]\.design-agent-open\s+:is\(\.properties-tabs,\s*\.properties-content,\s*\.properties-content:has\(>\s*\.inspector\)\)\s*\{\s*display:\s*none;/)
  })

  test('2795.2 ModelPickerPopover & ContextUsageRing Escape closes only the popover, never the AI dock, and leaves zero orphaned portals', () => {
    const editor = new Editor(blank())
    openAgentDock()
    expect(getAgentDock().open).toBe(true)

    const onDockKeyDown = vi.fn()
    render(
      <div onKeyDown={onDockKeyDown}>
        <ModelPickerPopover
          providers={providers}
          activeProvider={providers[0]}
          selectedModel="gpt-4o"
          onSelect={() => {}}
          onOpenSettings={() => {}}
          active={true}
        />
        <ContextUsageRing
          messages={[{ role: 'user', content: 'Design a card' }]}
          sessionUsage={{ inputTokens: 1200, outputTokens: 300, totalTokens: 1500, cacheReadTokens: 100 }}
          model="gpt-4o"
          autoCompactTokens={80000}
          canCompact={false}
          onCompact={() => {}}
          active={true}
        />
      </div>,
    )

    // 1) Open ModelPickerPopover, press Escape -> closes popover only, restores focus to trigger
    const trigger = mount.querySelector<HTMLButtonElement>('.nomi-model-trigger')!
    act(() => { trigger.click() })
    const popover = document.body.querySelector<HTMLElement>('.nomi-model-popover')
    expect(popover).not.toBeNull()
    act(() => {
      document.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))
    })
    expect(document.body.querySelector('.nomi-model-popover')).toBeNull()
    expect(getAgentDock().open).toBe(true)
    expect(document.activeElement).toBe(trigger)

    // 2) Open ContextUsageRing, press Escape -> closes ring tip only, leaves dock open
    const ringBtn = mount.querySelector<HTMLButtonElement>('[data-testid="context-usage-ring"] button')!
    act(() => { ringBtn.click() })
    expect(document.body.querySelector('.nomi-ctx-ring-tip')).not.toBeNull()
    act(() => {
      document.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))
    })
    expect(document.body.querySelector('.nomi-ctx-ring-tip')).toBeNull()
    expect(getAgentDock().open).toBe(true)
    expect(document.activeElement).toBe(ringBtn)

    // 3) Switching active=false auto-closes open portals (zero orphans when dock hides)
    act(() => { trigger.click(); ringBtn.click() })
    expect(document.body.querySelector('.nomi-model-popover')).not.toBeNull()
    expect(document.body.querySelector('.nomi-ctx-ring-tip')).not.toBeNull()
    render(
      <div onKeyDown={onDockKeyDown}>
        <ModelPickerPopover
          providers={providers}
          activeProvider={providers[0]}
          selectedModel="gpt-4o"
          onSelect={() => {}}
          onOpenSettings={() => {}}
          active={false}
        />
        <ContextUsageRing
          messages={[{ role: 'user', content: 'Design a card' }]}
          sessionUsage={{ inputTokens: 1200, outputTokens: 300, totalTokens: 1500 }}
          model="gpt-4o"
          autoCompactTokens={80000}
          canCompact={false}
          onCompact={() => {}}
          active={false}
        />
      </div>,
    )
    expect(document.body.querySelector('.nomi-model-popover')).toBeNull()
    expect(document.body.querySelector('.nomi-ctx-ring-tip')).toBeNull()

    // 4) Inside full DesignAgentPanel, Escape with ContextUsageRing open does NOT close dock
    render(<DesignAgentPanel editor={editor} active={true} onClose={() => setAgentDockOpen(false)} />)
    const panelRing = mount.querySelector<HTMLButtonElement>('[data-testid="context-usage-ring"] button')!
    act(() => { panelRing.click() })
    expect(document.body.querySelector('.nomi-ctx-ring-tip')).not.toBeNull()
    act(() => {
      panelRing.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))
    })
    expect(document.body.querySelector('.nomi-ctx-ring-tip')).toBeNull()
    expect(getAgentDock().open).toBe(true)
  })

  test('2795.3 ContextUsageRing hover then click pins popover open instead of self-closing', () => {
    render(
      <ContextUsageRing
        messages={[{ role: 'user', content: 'Hello' }, { role: 'assistant', content: 'World' }]}
        sessionUsage={{ inputTokens: 500, outputTokens: 200, totalTokens: 700, cacheReadTokens: 50 }}
        model="gpt-4o"
        autoCompactTokens={80000}
        canCompact={true}
        onCompact={() => {}}
        active={true}
      />,
    )
    const wrapper = mount.querySelector<HTMLElement>('[data-testid="context-usage-ring"]')!
    const btn = wrapper.querySelector<HTMLButtonElement>('button')!

    // Hover opens preview
    act(() => { wrapper.dispatchEvent(new dom.window.MouseEvent('mouseover', { bubbles: true })) })
    expect(document.body.querySelector('.nomi-ctx-ring-tip')).not.toBeNull()

    // Clicking while hovered pins it open (does NOT close!)
    act(() => { btn.click() })
    expect(document.body.querySelector('.nomi-ctx-ring-tip')).not.toBeNull()

    // Mouse leaving keeps pinned tip open
    act(() => { wrapper.dispatchEvent(new dom.window.MouseEvent('mouseout', { bubbles: true })) })
    expect(document.body.querySelector('.nomi-ctx-ring-tip')).not.toBeNull()

    // Second click unpins and closes
    act(() => { btn.click() })
    expect(document.body.querySelector('.nomi-ctx-ring-tip')).toBeNull()
  })

  test('2795.4 & 2795.6 design-agent.css keeps the header on one line, compacts composer, and gives dark-mode capability tags high contrast', () => {
    const css = readSrc('design-ai/design-agent.css')
    // #3067 superseded the wrap-based narrow layout: the 240px Figma dock must
    // never push its trailing close action onto a second row.
    expect(css).toMatch(/\.design-agent-header\s*\{[^}]*flex-wrap:\s*nowrap/)
    expect(css).toMatch(/\.design-agent-composer\s*\{[^}]*max-height:\s*48%/)
    expect(css).toMatch(/@media\s*\(max-height:\s*700px\)\s*\{[^}]*\.design-agent-composer\s*\{\s*max-height:\s*44%/)
    expect(css).toMatch(/:root\[data-sketch-appearance="dark"\]\s+\.nomi-cap-tag\.is-vision\s*\{[^}]*color:\s*#bfdbfe/)
    expect(css).toMatch(/:root\[data-sketch-appearance="dark"\]\s+\.nomi-cap-tag\.is-reason\s*\{[^}]*color:\s*#e9d5ff/)
  })

  test('2795.5 AgentSettings (all 8 sections) & ContextUsageRing leak zero Chinese in English mode and expose role=tab inside tablist', () => {
    interfacePreference.set({ locale: 'en', uiMode: 'figma' })
    const cjk = /[\u4e00-\u9fff]/

    // ContextUsageRing English check
    render(
      <ContextUsageRing
        messages={[{ role: 'user', content: 'Hello' }]}
        sessionUsage={{ inputTokens: 1200, outputTokens: 300, totalTokens: 1500, cacheReadTokens: 120 }}
        model="gpt-4o"
        autoCompactTokens={80000}
        canCompact={true}
        onCompact={() => {}}
        active={true}
      />,
    )
    const ringBtn = mount.querySelector<HTMLButtonElement>('[data-testid="context-usage-ring"] button')!
    expect(ringBtn.getAttribute('aria-label') || '').not.toMatch(cjk)
    act(() => { ringBtn.click() })
    const tipText = document.body.querySelector('.nomi-ctx-ring-tip')?.textContent ?? ''
    expect(tipText).toContain('Current context')
    expect(tipText).toContain('Session total')
    expect(tipText).not.toMatch(cjk)

    // AgentSettings across all 8 sections
    const sections: AgentSettingsSectionId[] = ['models', 'routing', 'usage', 'mcp', 'skills', 'images', 'memory', 'knowledge']
    for (const sec of sections) {
      render(<AgentSettings initialSection={sec} />)
      const text = mount.textContent ?? ''
      expect(text, `Section "${sec}" leaked CJK in English mode: ${text.slice(0, 200)}`).not.toMatch(cjk)
      for (const tablist of Array.from(mount.querySelectorAll('[role="tablist"]'))) {
        const tabs = tablist.querySelectorAll('[role="tab"]')
        expect(tabs.length, `tablist in "${sec}" missing role="tab" children`).toBeGreaterThan(0)
        for (const tab of Array.from(tabs)) {
          expect(tab.hasAttribute('aria-selected')).toBe(true)
        }
      }
    }
  })
})

// ============================================================================
// Issue #2796: Inspector & effect popover physical overlap & crushed labels
// ============================================================================
describe('#2796 Inspector & effect popover overlap, Sketch 4-side borders, Repeat/VectorBrush & Star', () => {
  test('2796.1–2796.5 CSS guards eliminate Glass/Blur/Border/Repeat/VectorBrush overlaps and Star/Slider/Export label crushes', () => {
    const figmaCss = readSrc('figma-editor-workspace.css')
    const sketchCss = readSrc('sketch-workspace.css')
    const stylesCss = readSrc('styles.css')

    // 2796.1 Figma GlassEffectPanel & BlurEffectPanel restore height: auto on .effect-fields .number-field
    expect(figmaCss).toMatch(/\.editor-shell\[data-ui-mode="figma"\]\s+\.inspector\s+\.effect-fields\s+\.number-field\s*\{[^}]*height:\s*auto/)
    expect(figmaCss).toMatch(/\.editor-shell\[data-ui-mode="figma"\]\s+\.inspector\s+\.blur-coordinates\s+\.number-field\s*\{[^}]*margin-top:/)

    // 2796.2 Sketch 4-side custom borders restore height: auto
    expect(sketchCss).toMatch(/\.inspector\s+\.sketch-border-controls\s+\.sketch-border-weights\s+\.number-field\s*\{[^}]*height:\s*auto/)

    // 2796.3 Sketch Repeat/VectorBrush input height + vertical row gap
    expect(sketchCss).toMatch(/\.inspector\s+\.number-field\s+input\s*\{[^}]*height:\s*100%[^}]*padding-block:\s*0/)
    expect(stylesCss).toMatch(/\.repeat-panel,\s*\.vector-brush-panel\s*\{[^}]*display:\s*grid;[^}]*gap:\s*6px/)

    // 2796.4 Star 2-column grid + full-width corner radius
    expect(stylesCss).toMatch(/\.geometry-primitive-fields\s*\{[^}]*grid-template-columns:\s*repeat\(2,\s*minmax\(0,\s*1fr\)\)/)
    expect(stylesCss).toMatch(/\.geometry-primitive-corner\s*\{[^}]*grid-column:\s*1\s*\/\s*-1/)

    // 2796.5 Sketch Blur/Glass stacked sliders, OpenType chips, Sketch paragraph fields, Export size
    expect(sketchCss).toMatch(/\.properties-content\s+\.effect-fields\s+\.number-field-with-slider\s*\{[^}]*grid-template-columns:\s*minmax\(0,\s*1fr\)/)
    expect(sketchCss).toMatch(/\.inspector\s+\.text-paragraph-fields\.field-grid\s*\{[^}]*grid-template-columns:\s*minmax\(0,\s*1fr\)/)
    expect(stylesCss).toMatch(/\.opentype-chip-grid\s*\{[^}]*minmax\(126px,\s*1fr\)/)
    expect(stylesCss).toMatch(/\.profile-point\s+\.field-grid\s*>\s*:first-child,\s*\.profile-point\s+\.field-grid\s*>\s*button:last-child\s*\{\s*grid-column:\s*1\s*\/\s*-1/)
  })

  test('2796.3 VectorBrushPanel mounts .vector-brush-panel class; 2796.4 Star Inspector wraps corner radius in .geometry-primitive-corner', () => {
    const editor = new Editor(blank())
    const star = node('star', 0, 0, 120, 120)
    star.name = 'L_Star'
    const vec = node('vector', 0, 0, 120, 120)
    vec.name = 'L_Vec'
    vec.network = { vertices: [{ id: 'v0', x: 0, y: 0 }, { id: 'v1', x: 100, y: 0 }], edges: [{ id: 'e0', from: 'v0', to: 'v1' }], fillRule: 'nonzero' }
    const pageId = editor.state.page
    editor.change('add star & vector', d => {
      const p = d.pages.find(x => x.id === pageId)!
      d.nodes[star.id] = star
      d.nodes[vec.id] = vec
      p.children.push(star.id, vec.id)
    })
    editor.select([star.id])

    render(<Inspector editor={editor} />)
    expect(mount.querySelector('.geometry-primitive-fields')).not.toBeNull()
    expect(mount.querySelector('.geometry-primitive-corner')).not.toBeNull()

    render(<VectorBrushPanel editor={editor} node={vec} />)
    expect(mount.querySelector('.vector-brush-panel')).not.toBeNull()
  })

  test('2796.6 Sketch polygon and star expose native Points/Ratio sliders while Figma keeps number-only fields', () => {
    interfacePreference.set({ uiMode: 'sketch', locale: 'en' })
    const editor = new Editor(blank())
    const polygon = node('polygon', 0, 0, 180, 140)
    const star = node('star', 220, 0, 180, 140)
    const pageId = editor.state.page
    editor.change('add primitives', document => {
      document.nodes[polygon.id] = polygon
      document.nodes[star.id] = star
      document.pages.find(page => page.id === pageId)!.children.push(polygon.id, star.id)
    })
    editor.select([polygon.id])
    render(<Inspector editor={editor} />)
    let ranges = [...mount.querySelectorAll<HTMLInputElement>('input[type="range"]')].map(input => input.getAttribute('aria-label'))
    expect(ranges).toContain('Point count slider')
    expect(ranges).not.toContain('Inner radius slider')
    editor.select([star.id])
    render(<Inspector editor={editor} />)
    ranges = [...mount.querySelectorAll<HTMLInputElement>('input[type="range"]')].map(input => input.getAttribute('aria-label'))
    expect(ranges).toContain('Point count slider')
    expect(ranges).toContain('Inner radius slider')
    interfacePreference.set({ uiMode: 'sketch', locale: 'zh-CN' })
    render(<Inspector editor={editor} />)
    ranges = [...mount.querySelectorAll<HTMLInputElement>('input[type="range"]')].map(input => input.getAttribute('aria-label'))
    expect(ranges).toContain('顶点数量滑块')
    expect(ranges).toContain('内半径滑块')
    interfacePreference.set({ uiMode: 'figma' })
    render(<Inspector editor={editor} />)
    ranges = [...mount.querySelectorAll<HTMLInputElement>('input[type="range"]')].map(input => input.getAttribute('aria-label'))
    expect(ranges).not.toContain('顶点数量滑块')
    expect(ranges).not.toContain('内半径滑块')
  })

  test('2796.5 StrokeProfilePanel translates Dynamic stroke & width-point fields into English without CJK leakage', () => {
    interfacePreference.set({ locale: 'en', uiMode: 'figma' })
    const doc = blank()
    const rect = node('rectangle', 0, 0, 100, 100)
    rect.name = 'StrokeRect'
    rect.dynamicStroke = { frequency: 2, wiggle: 30, smoothen: 40 }
    rect.strokes = [
      {
        id: 's-1',
        paint: paint('#000000'),
        width: 4,
        align: 'center',
        cap: 'butt',
        join: 'miter',
        dash: '',
        visible: true,
        widthProfile: [{ position: 0.25, left: 4, right: 4 }],
      },
    ]
    doc.nodes[rect.id] = rect
    doc.pages[0].children.push(rect.id)
    const editor = new Editor(doc)
    render(<StrokeProfilePanel n={editor.state.doc.nodes[rect.id]} index={0} editor={editor} update={() => {}} />)
    const text = mount.textContent ?? ''
    expect(text).toContain('Dynamic stroke')
    expect(text).toContain('Enable dynamic stroke')
    expect(text).toContain('Frequency')
    expect(text).toContain('Wiggle')
    expect(text).toContain('Smoothen')
    expect(text).not.toMatch(/[\u4e00-\u9fff]/)
  })
})

// ============================================================================
// Issue #2797: Modal & Inspector contrast blindness & diagnostic Escape/focus
// ============================================================================
describe('#2797 Modal & Inspector contrast blindness, Escape/focus traps & theme tokenization', () => {
  test('2797.1 RenderProfilePanel opens with role=dialog, dark high-contrast <select>, focus trap, and Escape close', () => {
    const opener = document.createElement('button')
    opener.textContent = 'Trigger'
    document.body.appendChild(opener)
    opener.focus()

    render(<RenderProfilePanel />)
    act(() => {
      window.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'P', metaKey: true, shiftKey: true, bubbles: true, cancelable: true }))
    })
    const panel = document.body.querySelector<HTMLElement>('.render-profile-panel')
    expect(panel).not.toBeNull()
    expect(panel!.getAttribute('role')).toBe('dialog')
    expect(panel!.contains(document.activeElement)).toBe(true)

    expect(panel!.querySelector('select')).toBeNull()
    const select = panel!.querySelector<HTMLButtonElement>('.render-profile-sample-select [role="combobox"]')!
    expect(select.dataset.value).toBe('')
    expect(select.style.backgroundColor).toBe('rgb(34, 43, 61)')
    expect(select.style.color).toBe('rgb(238, 242, 249)')

    // Escape closes panel and restores focus to opener
    act(() => {
      panel!.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))
    })
    expect(document.body.querySelector('.render-profile-panel')).toBeNull()
    expect(document.activeElement).toBe(opener)
    opener.remove()
  })

  test('2797.1 GpuMemoryPanel opens with role=dialog, theme-tokenized surfaces, focus inside, and Escape close', () => {
    const opener = document.createElement('button')
    document.body.appendChild(opener)
    opener.focus()

    render(<GpuMemoryPanel />)
    act(() => {
      window.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'G', code: 'KeyG', metaKey: true, shiftKey: true, altKey: true, bubbles: true, cancelable: true }))
    })
    const panel = document.body.querySelector<HTMLElement>('.gpu-memory-panel')
    expect(panel).not.toBeNull()
    expect(panel!.getAttribute('role')).toBe('dialog')
    expect(panel!.contains(document.activeElement)).toBe(true)
    expect(panel!.style.background).toContain('var(--workspace-panel')
    expect(panel!.style.color).toContain('var(--workspace-text')

    act(() => {
      panel!.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))
    })
    expect(document.body.querySelector('.gpu-memory-panel')).toBeNull()
    expect(document.activeElement).toBe(opener)
    opener.remove()
  })

  test('2797.2 & 2797.3 Sketch dark mode tokens cover --inspector-field, input:not([type]), .component-asset, and .design-tools button', () => {
    const sketchCss = readSrc('sketch-workspace.css')
    const stylesCss = readSrc('styles.css')
    const modalCss = readSrc('modal-system.css')

    expect(sketchCss).toMatch(/--inspector-field:\s*var\(--sketch-field\)/)
    expect(sketchCss).toMatch(/input\[type=search\],\s*input:not\(\[type\]\)/)
    expect(sketchCss).toMatch(/\.component-asset\s*\{[^}]*background:\s*var\(--sketch-field\)/)
    expect(stylesCss).toMatch(/\.component-asset\s*\{[^}]*background:\s*var\(--workspace-panel/)
    expect(stylesCss).toMatch(/\.design-tools\s+button[^{]*\{[^}]*background:\s*var\(--workspace-field/)
    expect(stylesCss).not.toMatch(/\.design-tools\s+button[^{]*\{[^}]*background:\s*#f5f5f9/)
    expect(modalCss).toMatch(/\.design-tools\s+button\.dialog-close-btn/)
  })

  test('2797.4 SketchGridSettingsDialog uses .primary Apply button and is registered in modal-system.css portal tokens & footer resets', () => {
    const modalCss = readSrc('modal-system.css')
    const gridCss = readSrc('sketch-grid-settings.css')
    expect(modalCss).toContain('.sketch-grid-backdrop')
    expect(modalCss).toContain('.gpu-memory-panel')
    expect(modalCss).toContain('.sketch-grid-dialog > footer')
    expect(gridCss).toMatch(/\.sketch-grid-dialog\s+footer\s*\{[^}]*height:\s*auto/)
    expect(gridCss).toMatch(/\.sketch-grid-dialog\s+footer\s+button\.primary/)

    const editor = new Editor(blank())
    interfacePreference.set({ locale: 'en', uiMode: 'sketch', sketchAppearance: 'dark' })
    render(
      <>
        <div className="sketch-window-zoom">
          <ViewControls editor={editor} size={{ width: 1200, height: 800 }} fit={() => {}} />
        </div>
        <SketchGridSettingsDialog editor={editor} available={true} />
      </>,
    )
    // Clicking "Grid settings…" from ViewControls [role="menu"] must close menu & open SketchGridSettingsDialog (not blocked by modalOwnsKeyboard)
    const viewDetails = mount.querySelector<HTMLDetailsElement>('details.view-menu')!
    act(() => {
      viewDetails.open = true
      viewDetails.dispatchEvent(new dom.window.Event('toggle'))
    })
    const gridBtn = Array.from(viewDetails.querySelectorAll<HTMLButtonElement>('.view-menu-body button'))
      .find(b => /Grid settings/i.test(b.textContent ?? ''))!
    expect(gridBtn).toBeTruthy()
    gridBtn.focus()
    act(() => { gridBtn.click() })
    const dialog = document.body.querySelector('.sketch-grid-dialog')
    expect(dialog).not.toBeNull()
    const applyBtn = dialog!.querySelector('footer button.primary')
    expect(applyBtn).not.toBeNull()
    expect(applyBtn?.textContent).toMatch(/Apply|应用/)
    // Direct requestSketchGridDialog still works when dialog is closed
    act(() => {
      dialog!.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))
    })
    expect(document.body.querySelector('.sketch-grid-dialog')).toBeNull()
    act(() => { requestSketchGridDialog(editor, 'square') })
    expect(document.body.querySelector('.sketch-grid-dialog')).not.toBeNull()
  })
})

// ============================================================================
// Issue #2798: Narrow window & dual-layout popover clipping & collisions
// ============================================================================
describe('#2798 Narrow window & dual-layout popover clipping, Home strip & drawer avoidance', () => {
  test('2798.1 ViewControls anchors Sketch .view-menu-body with position:fixed to escape overflow-x:auto header clipping', () => {
    interfacePreference.set({ locale: 'en', uiMode: 'sketch' })
    const editor = new Editor(blank())
    render(
      <div className="sketch-window-zoom">
        <ViewControls editor={editor} size={{ width: 800, height: 640 }} fit={() => {}} />
      </div>,
    )
    const details = mount.querySelector<HTMLDetailsElement>('details.view-menu')!
    const summary = details.querySelector<HTMLElement>('summary')!
    const body = details.querySelector<HTMLElement>('.view-menu-body')!
    vi.spyOn(summary, 'getBoundingClientRect').mockReturnValue(new dom.window.DOMRect(620, 10, 68, 32))
    Object.defineProperty(dom.window, 'innerWidth', { value: 800, configurable: true })
    Object.defineProperty(dom.window, 'innerHeight', { value: 640, configurable: true })

    act(() => {
      details.open = true
      details.dispatchEvent(new dom.window.Event('toggle'))
    })
    expect(body.style.position).toBe('fixed')
    expect(Number.parseFloat(body.style.top)).toBeGreaterThanOrEqual(42)
    expect(Number.parseFloat(body.style.left)).toBeGreaterThanOrEqual(8)
    expect(body.style.right).toBe('auto')

    const sketchCss = readSrc('sketch-workspace.css')
    expect(sketchCss).toMatch(/\.sketch-window-zoom\s+\.view-menu-body\s*\{[^}]*position:\s*fixed/)
  })

  test('2798.2 local-home.css beats inset tab-strip specificity to keep chooser strip on grid-row: 1', () => {
    const homeCss = readSrc('local-home.css')
    expect(homeCss).toMatch(/\.editor-shell\[data-ui-mode="figma"\]\[data-window-controls="inset"\]\.home-route-active\s*>\s*nav\[data-document-chooser-strip\]\s*\{[^}]*grid-row:\s*1/)
  })

  test('2798.3 DesignToolbar avoids overlaying narrow left/right drawers and styles.css raises toolbar z-index when either drawer opens', () => {
    const stylesCss = readSrc('styles.css')
    expect(stylesCss).toMatch(/\.editor-shell\[data-ui-mode="figma"\]:where\(:not\(\.chrome-hide-layers\),\s*:not\(\.chrome-hide-inspector\)\)\s+\.canvas-workspace\s*>\s*\.floating-toolbar\.figma-workspace-tools\s*\{\s*z-index:\s*37;/)

    const shell = document.createElement('div')
    shell.className = 'editor-shell'
    shell.dataset.uiMode = 'figma'
    const canvas = document.createElement('main')
    canvas.className = 'canvas-workspace'
    const layers = document.createElement('aside')
    layers.className = 'adaptive-layers-shell'
    const inspector = document.createElement('aside')
    inspector.className = 'properties-workspace'
    shell.append(layers, canvas, inspector)
    mount.appendChild(shell)

    vi.spyOn(canvas, 'getBoundingClientRect').mockReturnValue(new dom.window.DOMRect(0, 38, 800, 602))
    vi.spyOn(layers, 'getBoundingClientRect').mockReturnValue(new dom.window.DOMRect(0, 38, 240, 602))
    vi.spyOn(inspector, 'getBoundingClientRect').mockReturnValue(new dom.window.DOMRect(559, 38, 241, 602))
    const origRect = dom.window.HTMLElement.prototype.getBoundingClientRect
    vi.spyOn(dom.window.HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
      if (this.classList.contains('floating-toolbar')) return new dom.window.DOMRect(260, 580, 280, 40)
      return origRect.call(this)
    })

    const toolbarMount = createRoot(canvas)
    act(() => {
      toolbarMount.render(
        <DesignToolbar>
          <button type="button">Select</button>
          <button type="button">Frame</button>
        </DesignToolbar>,
      )
    })
    const toolbar = canvas.querySelector<HTMLElement>('.floating-toolbar')!
    expect(toolbar).not.toBeNull()
    // Center of safe band [240..559] is 399.5px (not unguarded 400px with drawer collision)
    const leftPx = Number.parseFloat(toolbar.style.left)
    expect(leftPx).toBeGreaterThanOrEqual(240)
    expect(leftPx).toBeLessThanOrEqual(559)
    act(() => { toolbarMount.unmount() })
  })

  test('2798.4 Figma narrow header protects .brand/.document-location min-width and Sketch offers an overflow menu <410px', () => {
    const stylesCss = readSrc('styles.css')
    const sketchCss = readSrc('sketch-workspace.css')
    expect(stylesCss).toMatch(/\.document-title\s*>\s*\.brand\s*\{[^}]*min-width:\s*24px/)
    expect(stylesCss).toMatch(/\.editor-shell\s+\.document-title\s+\.document-location\s*\{[^}]*min-width:\s*max-content/)
    expect(sketchCss).toMatch(/@container\s*\(width\s*<\s*410px\)\s*\{[\s\S]*\.tool-group\[data-sketch-tools="create"\][^}]*display:\s*none/)
    expect(sketchCss).toMatch(/@container\s*\(width\s*<\s*410px\)\s*\{[\s\S]*sketch-toolbar-overflow[^}]*display:\s*inline-grid/)
  })
})

// ============================================================================
// Issue #2799: Topbar, tabs, inspector & context menu interactions
// ============================================================================
describe('#2799 Topbar, tabs, inspector & context menu interactions', () => {
  test('2799.1 Figma horizontal WorkspaceTabs supports ArrowLeft/ArrowRight/Home/End, dirty indicator dot & DesktopSession dirty propagation', () => {
    const editor = new Editor(blank())
    let tabs: WorkspaceTab[] = [
      { id: 'doc-1', name: 'Alpha', persisted: true, dirty: true },
      { id: 'doc-2', name: 'Beta', persisted: true, dirty: false },
      { id: 'doc-3', name: 'Gamma', persisted: true, dirty: false },
    ]
    const fakeSession = {
      activeDocumentId: 'doc-1',
      tabsSnapshot: () => tabs,
      subscribeTabs: () => () => {},
      switchWorkspaceTab: vi.fn(async () => true),
      newDocument: vi.fn(async () => true),
      closeWorkspaceTab: vi.fn(async () => true),
      duplicateWorkspaceFile: vi.fn(async () => true),
      sourceNameFor: () => undefined,
    } as unknown as DesktopSession

    render(<WorkspaceTabs session={fakeSession} activeId="doc-1" editor={editor} />)
    const tablist = mount.querySelector<HTMLElement>('[role="tablist"]')!
    expect(tablist.getAttribute('aria-orientation')).toBe('horizontal')

    // Dirty indicator dot rendered on dirty tab only
    const dirtyDots = mount.querySelectorAll('[data-tab-dirty="true"]')
    expect(dirtyDots.length).toBe(1)

    // Keyboard navigation ArrowRight -> ArrowRight -> Home -> End
    const tabButtons = Array.from(tablist.querySelectorAll<HTMLButtonElement>('[role="tab"]'))
    tabButtons[0].focus()
    act(() => {
      tabButtons[0].dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true, cancelable: true }))
    })
    expect(document.activeElement).toBe(tabButtons[1])
    act(() => {
      tabButtons[1].dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'End', bubbles: true, cancelable: true }))
    })
    expect(document.activeElement).toBe(tabButtons[2])
    act(() => {
      tabButtons[2].dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'Home', bubbles: true, cancelable: true }))
    })
    expect(document.activeElement).toBe(tabButtons[0])

    // Real DesktopSession propagates dirty=false on pristine blank and dirty=true after edit
    const ok = <T,>(v: T): Promise<DesktopResult<T>> => Promise.resolve({ status: 'ok', value: v })
    const bridge = {
      version: 1,
      platform: 'darwin',
      openDocument: async () => ({ status: 'cancelled' }),
      saveDocument: async () => ({ status: 'cancelled' }),
      setDirty: async () => {},
      writeRecovery: async () => ok(undefined),
      clearRecovery: async () => ok(undefined),
      readRecovery: async () => ({ status: 'cancelled' }),
      acceptRecovery: async () => ok(undefined),
      onCommand: () => () => {},
      onCloseRequested: () => () => {},
      respondToClose: async () => ({ accepted: true }),
    } as unknown as DesktopBridge
    const session = new DesktopSession(bridge, editor, async () => 'discard')
    expect(Boolean(session.tabsSnapshot()[0]?.dirty)).toBe(false)
    editor.change('draw rect', d => {
      const r = node('rectangle', 10, 10, 40, 40)
      r.name = 'R'
      d.nodes[r.id] = r
      d.pages[0].children.push(r.id)
    })
    expect(session.tabsSnapshot()[0]?.dirty).toBe(true)
    session.dispose()
  })

  test('2799.2 Figma 241px inspector protects opacity scrub ◐ width and relaxes Blend mode select min-width', () => {
    const figmaCss = readSrc('figma-editor-workspace.css')
    expect(figmaCss).toMatch(/\.figma-appearance-row\s+\.number-field\s*>\s*\.number-scrub\s*\{[^}]*flex:\s*0\s+0\s+auto;[^}]*min-width:\s*max-content/)
    expect(figmaCss).toMatch(/\.editor-shell\[data-ui-mode="figma"\]\s+\.inspector\s+\.labeled-select\s+select\s*\{[^}]*min-width:\s*0/)
  })

  test('2799.3 Sketch WorkspaceActions nested LocalWindowControl keeps parent <details> open, closes portal when parent closes, and uses Sketch indigo accent', () => {
    ;(dom.window as unknown as { coreDesktop?: unknown }).coreDesktop = {
      version: 1,
      live: { openWindow: async () => ({ status: 'ok', value: undefined }) },
    }
    const editor = new Editor(blank())
    const fakeSession = { activeDocumentId: 'doc-1', status: { busy: false } } as unknown as DesktopSession
    const parentMenuClick = vi.fn((e: React.MouseEvent<HTMLDivElement>) => {
      const target = e.target as Element
      if (target.closest('button') && !target.closest('.local-window-control') && !target.closest('.local-window-popover')) {
        const d = e.currentTarget.closest('details')
        if (d) d.open = false
      }
    })

    render(
      <details className="workspace-actions" open>
        <summary>More</summary>
        <div className="workspace-actions-menu" onClick={parentMenuClick}>
          <LocalWindowControl
            editor={editor}
            session={fakeSession}
            live={{
              windowCount: 2,
              error: '',
              multiWindowActive: true,
            }}
          />
        </div>
      </details>,
    )

    const details = mount.querySelector<HTMLDetailsElement>('details.workspace-actions')!
    const trigger = details.querySelector<HTMLButtonElement>('.local-window-control > button')!
    vi.spyOn(trigger, 'getBoundingClientRect').mockReturnValue(new dom.window.DOMRect(100, 120, 140, 28))

    // Clicking nested LocalWindowControl opens popover AND keeps parent <details> open!
    act(() => { trigger.click() })
    expect(details.open).toBe(true)
    expect(document.body.querySelector('.local-window-popover')).not.toBeNull()

    // Closing parent <details> immediately dismisses the portaled popover (zero orphaned floating menu!)
    act(() => {
      details.open = false
      details.dispatchEvent(new dom.window.Event('toggle'))
    })
    expect(document.body.querySelector('.local-window-popover')).toBeNull()

    // Sketch portal accent tokens align to #595bff (#ffffff on #595bff = 4.81:1 AA)
    const modalCss = readSrc('modal-system.css')
    expect(modalCss).toContain('--workspace-accent: #595bff;')
    expect(modalCss).toContain('--workspace-muted: #aeaeb5;')
  })

  test('2799.4 App.tsx preserves Figma presentationChoices in .header-right when !figmaPreviewDocked', () => {
    const appSrc = readSrc('App.tsx')
    expect(appSrc).toMatch(/uiMode\s*===\s*'figma'\s*&&\s*!figmaPreviewDocked\s*&&\s*presentationChoices/)
  })

  test('2799.5 Figma CanvasContextMenu closes hovered submenu on ArrowLeft and Escape without closing root menu', () => {
    interfacePreference.set({ locale: 'en', uiMode: 'figma' })
    const editor = new Editor(blank())
    const rect = node('rectangle', 0, 0, 100, 100)
    rect.name = 'Box'
    const pageId = editor.state.page
    editor.change('add box', d => {
      d.nodes[rect.id] = rect
      d.pages.find(x => x.id === pageId)!.children.push(rect.id)
    })
    editor.select([rect.id])
    const onClose = vi.fn()

    render(
      <CanvasContextMenu
        editor={editor}
        x={120}
        y={120}
        worldPoint={{ x: 20, y: 20 }}
        onClose={onClose}
      />,
    )
    const copyBranch = Array.from(document.body.querySelectorAll<HTMLButtonElement>('.canvas-context-menu [role="menuitem"][aria-haspopup="menu"]'))
      .find(b => /copy/i.test(b.textContent ?? ''))
    expect(copyBranch).toBeTruthy()

    // Hover opens submenu (2 menus visible); React maps pointerover -> onPointerEnter
    act(() => {
      const ev = new dom.window.MouseEvent('pointerover', { bubbles: true })
      Object.defineProperty(ev, 'pointerType', { value: 'mouse' })
      copyBranch!.dispatchEvent(ev)
    })
    expect(document.body.querySelectorAll('.canvas-context-menu[role="menu"]').length).toBe(2)

    // ArrowLeft closes ONLY the submenu while parent item is focused
    copyBranch!.focus()
    act(() => {
      copyBranch!.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'ArrowLeft', bubbles: true, cancelable: true }))
    })
    expect(document.body.querySelectorAll('.canvas-context-menu[role="menu"]').length).toBe(1)
    expect(onClose).not.toHaveBeenCalled()

    // Re-open submenu and press Escape -> closes ONLY submenu; second Escape closes root menu
    act(() => {
      const ev = new dom.window.MouseEvent('pointerover', { bubbles: true })
      Object.defineProperty(ev, 'pointerType', { value: 'mouse' })
      copyBranch!.dispatchEvent(ev)
    })
    expect(document.body.querySelectorAll('.canvas-context-menu[role="menu"]').length).toBe(2)
    copyBranch!.focus()
    act(() => {
      copyBranch!.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))
    })
    expect(document.body.querySelectorAll('.canvas-context-menu[role="menu"]').length).toBe(1)
    expect(onClose).not.toHaveBeenCalled()
    act(() => {
      copyBranch!.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))
    })
    expect(onClose).toHaveBeenCalledTimes(1)
  })

  test('2799.6 ViewControls & LocalWindows expose menu ARIA roles and ArrowDown/ArrowUp/Home/End keyboard navigation', () => {
    const editor = new Editor(blank())
    render(<ViewControls editor={editor} size={{ width: 1200, height: 800 }} fit={() => {}} />)
    const details = mount.querySelector<HTMLDetailsElement>('details.view-menu')!
    const summary = details.querySelector<HTMLElement>('summary')!
    const menuBody = details.querySelector<HTMLElement>('.view-menu-body')!
    expect(menuBody.getAttribute('role')).toBeNull()

    act(() => {
      details.open = true
      details.dispatchEvent(new dom.window.Event('toggle'))
    })
    expect(menuBody.getAttribute('role')).toBe('dialog')
    summary.focus()
    act(() => {
      summary.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true, cancelable: true }))
    })
    expect(menuBody.contains(document.activeElement)).toBe(true)
    const buttons = [...menuBody.querySelectorAll<HTMLButtonElement>('button:not(:disabled)')]
    expect(buttons.length).toBeGreaterThan(1)
    buttons[0].focus()
    act(() => {
      buttons[0].dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true, cancelable: true }))
    })
    expect(document.activeElement).not.toBe(buttons[0])
    expect(menuBody.contains(document.activeElement)).toBe(true)

    // LocalWindows keyboard navigation
    ;(dom.window as unknown as { coreDesktop?: unknown }).coreDesktop = {
      version: 1,
      live: { openWindow: async () => ({ status: 'ok', value: undefined }) },
    }
    const fakeSession = { activeDocumentId: 'doc-1', status: { busy: false } } as unknown as DesktopSession
    render(
      <LocalWindowControl
        editor={editor}
        session={fakeSession}
        live={{
          windowCount: 2,
          error: '',
          multiWindowActive: true,
        }}
      />,
    )
    const winBtn = mount.querySelector<HTMLButtonElement>('.local-window-control > button')!
    expect(winBtn.getAttribute('aria-haspopup')).toBe('dialog')
    vi.spyOn(winBtn, 'getBoundingClientRect').mockReturnValue(new dom.window.DOMRect(100, 40, 120, 28))
    act(() => { winBtn.click() })
    const popover = document.body.querySelector<HTMLElement>('.local-window-popover')!
    expect(popover).not.toBeNull()
    winBtn.focus()
    act(() => {
      winBtn.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true, cancelable: true }))
    })
    expect(popover.contains(document.activeElement)).toBe(true)
    const firstItem = document.activeElement
    act(() => {
      firstItem!.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true, cancelable: true }))
    })
    expect(document.activeElement).not.toBe(firstItem)
  })
})
