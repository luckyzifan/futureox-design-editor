// @vitest-environment jsdom
// Focused regression tests for #6704 (P0), #6706 (P1), and #6690 (P1).
// PostCSS static contracts + JSDOM mounted component checks only; no real-GPU
// or packaged Electron claim is made.
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import postcss, { type Declaration, type Rule } from 'postcss'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { Canvas } from './Canvas'
import { Editor } from './engine'
import { interfacePreference } from './interface-preference'
import { applyInterfaceLayoutShortcut } from './layout-shortcut'
import { interfaceLayoutFromShortcut } from './interface-layout'
import { blank, defaultLayout, defaultTextStyle, node, paint, type DesignDocument } from './model'
import { MultiSelectionLayoutControls } from './MultiSelectionLayoutControls'
import { PrototypeWire } from './PrototypeWire'
import { RenderProfilePanel, renderProfileShortcut } from './RenderProfilePanel'
import { SketchListOptionsDialog } from './SketchListOptionsDialog'
import { SketchPrototypePopup } from './SketchPrototypePopup'
import { SketchToolbarNotices } from './SketchToolbarNotices'
import { SketchWindowTools } from './SketchWindowTools'
import { PropertiesWorkspace } from './WorkspaceLayoutHosts'
import { AppStatusFooter } from './app-status-chrome'
import { bitmapEditSnapshot, closeBitmapEdit } from './bitmap-pixel-edit'
import { canvasStatusLabel, missingImageAssetLayerNames, presentKernelStatus } from './canvas-status-label'
import { emptySystem } from './design-system'
import { PendingEditContext } from './pending-edit-context'
import { translateProfessional } from './professional-dialog-messages'
import { translateRuntimeError } from './runtime-error-i18n'
import { scene } from './geometry'
import { requestSketchListOptionsDialog } from './sketch-list-options'

vi.mock('./kernel/Surface', async () => {
  const { useLayoutEffect } = await import('react')
  return {
    KernelSurface(props: import('./kernel/Surface').SurfaceProps) {
      useLayoutEffect(() => {
        props.onPresentation?.({
          ...props,
          epoch: props.presentationEpoch ?? 0,
          pixelRatio: 1,
          managed: false,
        })
      }, [props.document, props.pageId, props.view, props.width, props.height, props.presentationEpoch, props.onPresentation])
      return <div data-testid="mock-kernel-surface" />
    },
  }
})

const readText = (rel: string) => readFileSync(new URL(rel, import.meta.url), 'utf8')
const parseCss = (rel: string) => postcss.parse(readText(rel))

const declsOf = (rule: Rule): Record<string, string> =>
  Object.fromEntries(rule.nodes.filter((n): n is Declaration => n.type === 'decl').map(d => [d.prop, d.value]))

function contrastRatio(fg: string, bg: string): number {
  const lin = (hex: string) => {
    const clean = hex.replace('#', '')
    const full = clean.length === 3 ? clean.split('').map(c => c + c).join('') : clean
    return [0, 2, 4]
      .map(i => parseInt(full.slice(i, i + 2), 16) / 255)
      .map(c => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4))
  }
  const lum = (hex: string) => {
    const [r, g, b] = lin(hex)
    return 0.2126 * r + 0.7152 * g + 0.0722 * b
  }
  const a = lum(fg)
  const b = lum(bg)
  return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05)
}

function ancestorRuleSelectors(rule: Rule): string[] {
  const chain: string[] = []
  let parent: postcss.AnyNode | postcss.Document | undefined = rule.parent
  while (parent) {
    if (parent.type === 'rule') chain.push((parent as Rule).selector)
    parent = parent.parent
  }
  return chain
}

let root: Root
let mount: HTMLDivElement
const editors: Editor[] = []
let savedPlatform: PropertyDescriptor | undefined

function makeEditor(doc: DesignDocument) {
  const editor = new Editor(doc)
  editors.push(editor)
  return editor
}

beforeEach(() => {
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  if (typeof globalThis.ResizeObserver === 'undefined') {
    ;(globalThis as { ResizeObserver?: unknown }).ResizeObserver = class {
      observe() {}
      unobserve() {}
      disconnect() {}
    }
  }
  if (typeof window.matchMedia !== 'function') {
    window.matchMedia = () => ({
      matches: false,
      media: '',
      onchange: null,
      addListener() {},
      removeListener() {},
      addEventListener() {},
      removeEventListener() {},
      dispatchEvent: () => false,
    })
  }
  savedPlatform = Object.getOwnPropertyDescriptor(window.navigator, 'platform')
  localStorage.clear()
  interfacePreference.reset()
  interfacePreference.set({ uiMode: 'sketch', locale: 'zh-CN', sketchAppearance: 'light' })
  closeBitmapEdit()
  mount = document.createElement('div')
  document.body.append(mount)
  root = createRoot(mount)
})

afterEach(async () => {
  await act(async () => root.unmount())
  mount.remove()
  document.body.replaceChildren()
  for (const editor of editors.splice(0)) editor.dispose()
  closeBitmapEdit()
  interfacePreference.reset()
  if (savedPlatform) Object.defineProperty(window.navigator, 'platform', savedPlatform)
  vi.restoreAllMocks()
})

describe('#6704 Sketch Components View z-index/<=990px, Prototype tab CSS/drag, and Design-mode wire handles', () => {
  test('Defect 1: Components View topbar clears .editor-header (z-index > 90, no-drag, pointer-events) and avoids <=990px collision', () => {
    const modal = parseCss('./modal-system.css')
    const assets = parseCss('./sketch-assets.css')

    let headerZ = 0
    let passThroughFound = false
    let clustersInteractive = false
    let modalControlsZ = 0
    modal.walkRules(rule => {
      const sel = rule.selector.replace(/\s+/g, ' ').trim()
      const decls = declsOf(rule)
      if (sel === '.editor-shell > .editor-header' && decls['z-index']) {
        headerZ = Math.max(headerZ, Number(decls['z-index']))
      }
      if (sel.includes('[data-sketch-assets] > .editor-header')) {
        if (decls['pointer-events'] === 'none' && decls['-webkit-app-region'] === 'no-drag') {
          passThroughFound = true
        }
      }
      if (sel.includes('[data-sketch-assets] > .editor-header > :is(.sketch-workspace-switch, .header-right)')) {
        if (decls['pointer-events'] === 'auto') clustersInteractive = true
      }
      if (sel.includes('[data-sketch-assets] .sketch-components-view :is(.layer-tabs, .asset-size, .asset-new)')) {
        modalControlsZ = Number(decls['z-index'] || 0)
        expect(decls['-webkit-app-region']).toBe('no-drag')
      }
    })
    expect(headerZ).toBe(90)
    expect(passThroughFound).toBe(true)
    expect(clustersInteractive).toBe(true)
    expect(modalControlsZ).toBeGreaterThan(headerZ)

    let assetsControlsZ = 0
    let narrowAssetNewLeft = ''
    let narrowColorFormLeft = ''
    assets.walkRules(rule => {
      const sel = rule.selector.replace(/\s+/g, ' ').trim()
      const decls = declsOf(rule)
      if (sel === '.layer-tabs, .asset-size, .asset-new') {
        assetsControlsZ = Math.max(assetsControlsZ, Number(decls['z-index'] || 0))
      }
      const inNarrow = rule.parent?.type === 'atrule' && rule.parent.name === 'media' && rule.parent.params.includes('990px')
      if (inNarrow && sel === '.asset-new') narrowAssetNewLeft = decls.left ?? ''
      if (inNarrow && sel === '.sketch-color-variable-form') narrowColorFormLeft = decls.left ?? ''
    })
    expect(assetsControlsZ).toBeGreaterThan(headerZ)
    expect(narrowAssetNewLeft).toContain('var(--asset-left)')
    expect(narrowAssetNewLeft).not.toBe('10px')
    expect(narrowColorFormLeft).toContain('var(--asset-left)')
  })

  test('Defect 2: Sketch Prototype tab preserves .sketch-design-content styles/dark/stack/agent-hide and unclips dragged SketchPrototypePopup', async () => {
    const sketchCss = readText('./sketch-workspace.css')
    const stackCss = readText('./sketch-stack-controls.css')
    const protoCss = parseCss('./sketch-prototyping.css')
    const chromeCss = readText('./chrome-polish.css')
    const stylesCss = readText('./styles.css')

    // All Sketch inspector stylesheets cover .sketch-design-content alongside .properties-content.
    expect(sketchCss).toContain('.editor-shell[data-ui-mode="sketch"] .sketch-design-content,')
    expect(sketchCss).toContain(':is(.properties-content, .sketch-design-content) .inspector')
    expect(sketchCss).toContain('.editor-shell[data-ui-mode="sketch"].design-agent-open :is(.sketch-floating-design-inspector, .sketch-design-content)')
    expect(stackCss).toContain('.editor-shell[data-ui-mode="sketch"] .sketch-design-content .inspector,')
    expect(chromeCss).toContain('.editor-shell[data-ui-mode] .sketch-design-content .inspector :is(h3, h4)')
    expect(stylesCss).toContain('.editor-shell.design-agent-open .sketch-floating-design-inspector,')
    expect(stylesCss).toContain('.sketch-design-content .number-field {')

    // SketchPrototypePopup wrapper has overflow: visible so transform drag is never clipped,
    // while the popup card itself restores border, radius, shadow, and internal scrolling.
    let wrapperDecls: Record<string, string> = {}
    let cardDecls: Record<string, string> = {}
    protoCss.walkRules(rule => {
      const sel = rule.selector.replace(/\s+/g, ' ').trim()
      if (sel === '.editor-shell[data-ui-mode="sketch"] .properties-content:has(> .sketch-prototype-popup)') {
        wrapperDecls = declsOf(rule)
      }
      if (sel === '.editor-shell[data-ui-mode="sketch"] .properties-content:has(> .sketch-prototype-popup) > .sketch-prototype-popup') {
        cardDecls = declsOf(rule)
      }
    })
    expect(wrapperDecls.overflow).toBe('visible')
    expect(wrapperDecls['pointer-events']).toBe('none')
    expect(cardDecls['pointer-events']).toBe('auto')
    expect(cardDecls.overflow).toBe('auto')
    expect(cardDecls.border).toContain('var(--workspace-border)')
    expect(cardDecls['border-radius']).toBeTruthy()
    expect(cardDecls['border-radius']).not.toBe('0')
    expect(cardDecls['box-shadow']).toBeTruthy()
    expect(cardDecls['box-shadow']).not.toBe('none')

    // Mounted PropertiesWorkspace keeps prototype popup + design inspector coexisting,
    // and dragging SketchPrototypePopup updates its translate offset cleanly.
    const doc = blank('Proto Drag')
    const frame = node('frame', 0, 0, 200, 160)
    doc.nodes[frame.id] = frame
    doc.pages[0].children = [frame.id]
    const editor = makeEditor(doc)
    editor.select([frame.id])
    await act(async () => {
      root.render(
        <PendingEditContext.Provider value={editor}>
          <PropertiesWorkspace
            panelRef={null}
            label="属性"
            resize={null}
            agent={null}
            titles={{ design: '设计', prototype: '原型' }}
            tab="prototype"
            onTab={() => {}}
            prototype={<SketchPrototypePopup editor={editor} armed={false} english={false} close={() => {}} />}
          >
            <aside className="inspector" data-testid="design-inspector-stub" />
          </PropertiesWorkspace>
        </PendingEditContext.Provider>,
      )
    })
    expect(mount.querySelector('.sketch-floating-design-inspector > .sketch-design-content > .inspector')).not.toBeNull()
    const popup = mount.querySelector<HTMLElement>('.properties-content > .sketch-prototype-popup')!
    expect(popup).not.toBeNull()
    const header = popup.querySelector<HTMLElement>('header')!
    const pointer = (type: string, x: number, y: number) => {
      const ev = new MouseEvent(type, { bubbles: true, cancelable: true, button: 0, clientX: x, clientY: y })
      Object.assign(ev, { pointerId: 1, isPrimary: true })
      return ev
    }
    await act(async () => { header.dispatchEvent(pointer('pointerdown', 100, 100)) })
    await act(async () => { header.dispatchEvent(pointer('pointermove', 145, 130)) })
    await act(async () => { header.dispatchEvent(pointer('pointerup', 145, 130)) })
    expect(popup.style.transform).toBe('translate(45px, 30px)')
  })

  test('Defect 3: Sketch Design mode suppresses all 4 + edge handles on wired layers while keeping sketch-wire-head and Prototype mode handles', async () => {
    interfacePreference.set({ uiMode: 'sketch', locale: 'en' })
    const doc = blank('Design wire handles')
    doc.schemaVersion = 39
    const cardA = node('frame', 0, 0, 200, 160)
    const cardB = node('frame', 320, 0, 200, 160)
    doc.nodes = { [cardA.id]: cardA, [cardB.id]: cardB }
    doc.pages[0].children = [cardA.id, cardB.id]
    doc.prototype = {
      interactions: {
        [cardA.id]: [{ trigger: 'click', actions: [{ kind: 'navigate', target: cardB.id, transitionStyle: 'none' }] }],
      },
    }
    const editor = makeEditor(doc)
    editor.load(doc)
    editor.set({ view: { x: 0, y: 0, zoom: 1 } })
    editor.select([cardA.id])

    // Sketch Design tab (sketchPrototype = false): 0 '+' handles so N/E/S/W resize handles stay unobstructed.
    await act(async () => {
      root.render(<Canvas editor={editor} sketchPrototype={false} inspectorVisible={false} />)
      for (let i = 0; i < 6; i++) await Promise.resolve()
    })
    expect(mount.querySelectorAll('[data-testid^="prototype-wire-handle"]')).toHaveLength(0)
    expect(mount.querySelector('[data-testid="sketch-wire-head"]')).not.toBeNull()

    // Sketch Prototype tab (sketchPrototype = true): all 4 '+' handles remain available.
    const entries = scene(editor.state.doc, editor.state.page)
    await act(async () => {
      root.render(<PrototypeWire editor={editor} entries={entries} view={{ x: 0, y: 0, zoom: 1 }} locale="en" sketch />)
    })
    expect(mount.querySelectorAll('[data-testid^="prototype-wire-handle"]')).toHaveLength(4)
    expect(mount.querySelector('[data-testid="sketch-wire-head"]')).not.toBeNull()
  })
})

describe('#6706 Dark contrast, dead nested CSS, responsive topbar, bitmap edit, native controls, and shortcut collision', () => {
  test('Defect 1: Figma dark Frame presets, Sketch dark dropdowns, error texts, picker frame, and accent fills clear WCAG AA (>=4.5:1)', () => {
    const variants = parseCss('./sketch-variants.css')
    const modal = parseCss('./modal-system.css')
    const sketch = parseCss('./sketch-workspace.css')
    const assets = parseCss('./sketch-assets.css')
    const stack = readText('./sketch-stack-controls.css')
    const shared = readText('./sketch-shared-style.css')
    const proto = readText('./sketch-prototyping.css')

    // 1.1 Figma dark Frame preset hover, muted text, and template preview surface
    let hoverBg = ''
    let smallColor = ''
    let previewBg = ''
    let previewBorder = ''
    let darkVariantStatus = ''
    let darkFindError = ''
    variants.walkRules(rule => {
      const sel = rule.selector.replace(/\s+/g, ' ').trim()
      const decls = declsOf(rule)
      if (sel === '.sketch-frame-template-list button:hover') hoverBg = decls.background ?? ''
      if (sel === '.sketch-frame-template-list button small') smallColor = decls.color ?? ''
      if (sel === '.sketch-frame-template-list button .sketch-template-preview') {
        previewBg = decls.background ?? ''
        previewBorder = decls.border ?? ''
      }
      if (sel.includes('[data-sketch-appearance="dark"]') && sel.includes('.sketch-edit-variants-grid td[role=status]')) {
        darkVariantStatus = decls.color ?? ''
      }
      if (sel.includes('[data-sketch-appearance="dark"]') && sel.includes('.sketch-find-percent-error')) {
        darkFindError = decls.color ?? ''
      }
    })
    expect(hoverBg).toContain('var(--workspace-hover')
    expect(smallColor).toContain('var(--workspace-muted')
    expect(previewBg).toContain('var(--workspace-field')
    expect(previewBorder).toContain('var(--workspace-border')
    expect(previewBorder).not.toContain('--sketch-border')
    // Figma dark tokens: #ffffff on #383838 hover and #b3b3b3 on #383838/#2c2c2c
    expect(contrastRatio('#ffffff', '#383838')).toBeGreaterThanOrEqual(4.5)
    expect(contrastRatio('#b3b3b3', '#383838')).toBeGreaterThanOrEqual(4.5)
    expect(contrastRatio(darkVariantStatus, '#242426')).toBeGreaterThanOrEqual(4.5)
    expect(contrastRatio(darkFindError, '#242426')).toBeGreaterThanOrEqual(4.5)

    // 1.2 Sketch dark overlay dropdown tokens: selected ink on #383842/#242426 and white on filled accent
    let darkOverlayAccent = ''
    let darkOverlayInk = ''
    let darkOverlaySelected = ''
    let darkOverlayPanel = ''
    let mapsWorkspaceAccentToInk = false
    modal.walkRules(rule => {
      const sel = rule.selector.replace(/\s+/g, ' ').trim()
      const decls = declsOf(rule)
      if (sel.startsWith(':root[data-sketch-appearance="dark"] body[data-ui-mode="sketch"]')) {
        darkOverlayAccent = decls['--overlay-accent'] ?? darkOverlayAccent
        darkOverlayInk = decls['--overlay-accent-ink'] ?? darkOverlayInk
        darkOverlaySelected = decls['--overlay-selected'] ?? darkOverlaySelected
        darkOverlayPanel = decls['--overlay-panel'] ?? darkOverlayPanel
      }
      if (sel.startsWith(':is(body[data-ui-mode="sketch"])') && decls['--workspace-accent']?.includes('--overlay-accent-ink')) {
        mapsWorkspaceAccentToInk = true
      }
    })
    expect(mapsWorkspaceAccentToInk).toBe(true)
    expect(contrastRatio(darkOverlayInk, darkOverlaySelected)).toBeGreaterThanOrEqual(4.5)
    expect(contrastRatio(darkOverlayInk, darkOverlayPanel)).toBeGreaterThanOrEqual(4.5)
    expect(contrastRatio('#ffffff', darkOverlayAccent)).toBeGreaterThanOrEqual(4.5)

    // 1.3 Sketch dark missing-fonts badge, save-error icon, picker frame, and --workspace-accent-fill
    let darkAccentFill = ''
    let darkMissingFontsColor = ''
    let darkMissingFontsBg = ''
    let darkSaveErrorColor = ''
    sketch.walkRules(rule => {
      const sel = rule.selector.replace(/\s+/g, ' ').trim()
      const decls = declsOf(rule)
      const ancestors = ancestorRuleSelectors(rule).join(' ')
      if (ancestors.includes('data-sketch-appearance="dark"') || sel.includes('data-sketch-appearance="dark"')) {
        if (decls['--workspace-accent-fill']) darkAccentFill = decls['--workspace-accent-fill']
        if (sel.includes('.header-missing-fonts-badge')) {
          darkMissingFontsColor = decls.color ?? ''
          darkMissingFontsBg = decls.background ?? '#191919'
        }
        if (sel.includes('summary[data-save-error]')) {
          darkSaveErrorColor = decls.color ?? ''
        }
      }
    })
    expect(contrastRatio('#ffffff', darkAccentFill)).toBeGreaterThanOrEqual(4.5)
    expect(contrastRatio(darkMissingFontsColor, darkMissingFontsBg)).toBeGreaterThanOrEqual(4.5)
    expect(contrastRatio(darkSaveErrorColor, '#191919')).toBeGreaterThanOrEqual(4.5)

    // Asset picker large frame avoids hardcoded #ffffff and all 6 white-text accent buttons use --workspace-accent-fill
    let largeFrameBg = ''
    assets.walkRules(rule => {
      if (rule.selector.trim() === '.sketch-asset-picker-large-frame') largeFrameBg = declsOf(rule).background ?? ''
    })
    expect(largeFrameBg).not.toBe('#ffffff')
    expect(largeFrameBg).toContain('var(--workspace-panel)')
    expect(readText('./sketch-assets.css')).toContain('&[data-active] { background: var(--workspace-accent-fill, var(--workspace-accent)); color: white;')
    expect(stack).not.toMatch(/color:\s*white;\s*background:\s*var\(--workspace-accent\)/)
    expect(shared).toContain('background: var(--workspace-accent-fill, var(--workspace-accent));')
    expect(proto).toContain('.sketch-scroll-directions button[aria-checked=true] { color: white; background: var(--workspace-accent-fill, var(--workspace-accent)); }')
    expect(readText('./sketch-workspace.css')).toContain('> button[aria-pressed=true] { background: var(--workspace-accent-fill, var(--workspace-accent)); color: white; }')
  })

  test('Defect 2: zero double-nested dead CSS selectors and [data-toolbar-labels="true"] outranks circular icon lock', () => {
    const sketch = parseCss('./sketch-workspace.css')
    const shared = parseCss('./sketch-shared-style.css')

    sketch.walkRules(rule => {
      const ancestors = ancestorRuleSelectors(rule).join(' ')
      if (ancestors.includes('.properties-content')) {
        expect(rule.selector, `double-nested .editor-shell inside .properties-content: ${rule.selector}`)
          .not.toContain('.editor-shell[data-ui-mode="sketch"]')
        expect(rule.selector, `double-nested .properties-content inside .properties-content: ${rule.selector}`)
          .not.toContain('.properties-content')
      }
    })
    shared.walkRules(rule => {
      const ancestors = ancestorRuleSelectors(rule).join(' ')
      if (ancestors.includes('.asset-style')) {
        expect(rule.selector, `double-nested .asset-style inside .asset-style: ${rule.selector}`)
          .not.toMatch(/\.asset-style(?![-\w])/)
      }
    })

    // Icon & Text toolbar rule outranks (0,6,1) circular tool button lock
    let labelRuleFound = false
    sketch.walkRules(rule => {
      const sel = rule.selector.replace(/\s+/g, ' ').trim()
      if (sel.includes('.editor-shell[data-ui-mode="sketch"] .editor-header .floating-toolbar.sketch-window-tools[data-toolbar-labels="true"]')) {
        const decls = declsOf(rule)
        expect(decls.width).toBe('auto')
        expect(decls.display).toBe('inline-flex')
        expect(decls['border-radius']).toBe('18px')
        labelRuleFound = true
      }
    })
    expect(labelRuleFound).toBe(true)
  })

  test('Defect 3.1: SketchToolbarNotices omits Comments (0) when commentCount is 0 and renders Comments (N) when N > 0', async () => {
    const doc = blank('Notices 0 comments')
    doc.schemaVersion = 4
    const text = node('text', 0, 0, 100, 30)
    text.text = 'Hello'
    text.fontSize = 16
    text.textStyle = { ...defaultTextStyle(), fontId: 'default' }
    doc.nodes[text.id] = text
    doc.pages[0].children = [text.id]
    const system = emptySystem()
    system.fontSources = { [text.id]: { style: 'MissingFont-Regular' } }
    doc.designSystem = system
    const editor = makeEditor(doc)

    await act(async () => {
      root.render(
        <SketchToolbarNotices
          editor={editor}
          locale="en"
          onOpenFonts={() => {}}
          onOpenLibraries={() => {}}
          onOpenComments={() => {}}
        />,
      )
    })
    expect(mount.querySelector('[data-testid="header-missing-fonts-badge"]')?.textContent).toBe('Missing fonts (1)')
    expect(mount.querySelector('[data-testid="header-comments-badge"]')).toBeNull()

    // Adding an unresolved comment shows Comments (1).
    await act(async () => {
      editor.change('add comment', draft => {
        draft.reviews = [{
          id: 'c1',
          kind: 'comment',
          pageId: draft.pages[0].id,
          position: { x: 10, y: 10 },
          resolved: false,
          messages: [{ id: 'm1', author: 'A', text: 'hi', createdAt: 1 }],
        }]
      })
    })
    expect(mount.querySelector('[data-testid="header-comments-badge"]')?.textContent).toBe('Comments (1)')
  })

  test('Defect 3.2: narrow non-macOS [data-side-panels-docked] topbar stays aligned/opaque and macOS 200px left bar compacts', () => {
    const sketchCss = readText('./sketch-workspace.css')
    expect(sketchCss).toContain('&[data-side-panels-docked] > .editor-header.sketch-window-toolbar')
    expect(sketchCss).toContain('&[data-side-panels-docked]:not(.chrome-hide-layers) .editor-header .sketch-workspace-switch')
    expect(sketchCss).toContain('container: sketch-left-bar / inline-size;')
    expect(sketchCss).toContain('@container sketch-left-bar (max-width: 229px)')
  })

  test('Defect 3.3: SketchWindowTools Edit Bitmap invokes bitmap pixel edit instead of switching to vector tool', async () => {
    const doc = blank('Bitmap context')
    const rect = node('rectangle', 10, 10, 120, 80)
    rect.fills = [{ ...paint('#ffffff'), kind: 'image', image: 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+X2dIAAAAASUVORK5CYII=' }]
    doc.nodes[rect.id] = rect
    doc.pages[0].children = [rect.id]
    const editor = makeEditor(doc)
    editor.select([rect.id])

    const noop = () => {}
    await act(async () => {
      root.render(
        <SketchWindowTools
          editor={editor}
          disabled={false}
          onPresets={noop}
          onImages={noop}
          onSystems={noop}
          onShapeBuilder={noop}
          onSection={noop}
          onEditText={noop}
          onPreview={noop}
        />,
      )
    })
    const btn = mount.querySelector<HTMLButtonElement>('[data-sketch-context-action="edit-bitmap"]')!
    expect(btn).not.toBeNull()
    expect(btn.disabled).toBe(false)
    await act(async () => { btn.click() })
    expect(editor.state.tool).toBe('select')
    expect(bitmapEditSnapshot()).not.toBeNull()
    expect(bitmapEditSnapshot()?.nodeId).toBe(rect.id)
  })

  test('Defect 3.4: SketchListOptionsDialog uses AppSelect (zero native select/number) and MultiSelectionLayoutControls min/max use text decimal inputs', async () => {
    const doc = blank('Controls')
    const text = node('text', 0, 0, 200, 60)
    text.text = 'One\nTwo'
    const stack = node('frame', 0, 80, 260, 100)
    stack.layout = { ...defaultLayout(), mode: 'horizontal', gap: 12 }
    const a = node('rectangle', 0, 0, 100, 60)
    const b = node('rectangle', 112, 0, 100, 60)
    stack.children = [a.id, b.id]
    doc.nodes = { [text.id]: text, [stack.id]: stack, [a.id]: a, [b.id]: b }
    doc.pages[0].children = [text.id, stack.id]
    const editor = makeEditor(doc)

    editor.select([text.id])
    await act(async () => { root.render(<SketchListOptionsDialog editor={editor} />) })
    await act(async () => { expect(requestSketchListOptionsDialog(editor)).toBe(true) })
    const dialog = document.body.querySelector<HTMLElement>('[data-testid="sketch-list-options-dialog"]')!
    expect(dialog.querySelector('select')).toBeNull()
    expect(dialog.querySelector('input[type="number"]')).toBeNull()
    const kindTrigger = dialog.querySelector<HTMLButtonElement>('[data-testid="sketch-list-options-kind"]')!
    expect(kindTrigger.getAttribute('role')).toBe('combobox')
    await act(async () => { kindTrigger.click() })
    await act(async () => {
      document.querySelector<HTMLButtonElement>('[role="listbox"] [role="option"][data-value="ordered"]')!.click()
    })
    expect(dialog.querySelector('select')).toBeNull()
    expect(dialog.querySelector('input[type="number"]')).toBeNull()
    expect(dialog.querySelector('[data-testid="sketch-list-options-number-style"]')?.getAttribute('role')).toBe('combobox')

    editor.select([a.id, b.id])
    await act(async () => {
      root.render(
        <PendingEditContext.Provider value={editor}>
          <MultiSelectionLayoutControls editor={editor} nodes={[a, b]} sketch />
        </PendingEditContext.Provider>,
      )
    })
    expect(mount.querySelectorAll('input[type="number"]')).toHaveLength(0)
    for (const label of ['最小宽度', '最小高度', '最大宽度', '最大高度']) {
      const input = mount.querySelector<HTMLInputElement>(`input[aria-label="${label}"]`)!
      expect(input).not.toBeNull()
      expect(input.type).toBe('text')
      expect(input.getAttribute('inputmode')).toBe('decimal')
    }
  })

  test('Defect 3.5: Win/Linux Sketch RenderProfilePanel shortcut Ctrl+Alt+Shift+B does not collide with FIGMA_LAYOUT_COMBO', async () => {
    Object.defineProperty(window.navigator, 'platform', { configurable: true, value: 'Linux x86_64' })
    interfacePreference.set({ uiMode: 'sketch', locale: 'en' })
    const shortcut = renderProfileShortcut()
    expect(shortcut).toEqual({ code: 'KeyB', key: 'b', alt: true, display: 'Ctrl+Alt+Shift+B' })

    const captureLayout = (event: KeyboardEvent) => { applyInterfaceLayoutShortcut(event) }
    window.addEventListener('keydown', captureLayout, true)
    try {
      await act(async () => { root.render(<RenderProfilePanel />) })
      const event = new KeyboardEvent('keydown', {
        key: 'B', code: 'KeyB', ctrlKey: true, altKey: true, shiftKey: true, bubbles: true, cancelable: true,
      })
      expect(interfaceLayoutFromShortcut(event)).toBeNull()
      await act(async () => { window.dispatchEvent(event) })
      expect(interfacePreference.getSnapshot().uiMode).toBe('sketch')
      expect(document.body.querySelector('.render-profile-panel')).not.toBeNull()
    } finally {
      window.removeEventListener('keydown', captureLayout, true)
    }
  })
})

describe('#6690 localize "Image fill has no asset" in Chinese and identify affected layer', () => {
  test('canvasStatusLabel, presentKernelStatus, runtime-error-i18n, and AppStatusFooter localize cleanly without altering Rust error text', async () => {
    expect(canvasStatusLabel('Image fill has no asset')).toBe('图片填充缺少图片资源')
    expect(canvasStatusLabel('Error: Image fill has no asset')).toBe('图片填充缺少图片资源')
    expect(presentKernelStatus('Image fill has no asset', 'zh-CN')).toBe('图片填充缺少图片资源')
    expect(presentKernelStatus('Error: Image fill has no asset', 'en')).toBe('Image fill is missing its image asset')
    expect(translateRuntimeError('图片填充缺少图片资源', 'en')).toBe('Image fill is missing its image asset')
    expect(translateProfessional(canvasStatusLabel('Image fill has no asset'), 'en')).toBe('Image fill is missing its image asset')

    // Document with 1 visible missing-asset layer on active page + 1 hidden layer + 1 layer on another page
    const doc = blank('117')
    const missingRect = node('rectangle', 0, 0, 100, 100)
    missingRect.name = '矩形'
    missingRect.fills = [{ ...paint('#ffffff'), kind: 'image' }]
    const hiddenRect = node('rectangle', 120, 0, 100, 100)
    hiddenRect.name = '隐藏图'
    hiddenRect.visible = false
    hiddenRect.fills = [{ ...paint('#ffffff'), kind: 'image' }]
    const okRect = node('rectangle', 240, 0, 100, 100)
    okRect.name = '正常图'
    okRect.fills = [{ ...paint('#ffffff'), kind: 'image', image: 'data:image/png;base64,AA==' }]
    doc.nodes = { [missingRect.id]: missingRect, [hiddenRect.id]: hiddenRect, [okRect.id]: okRect }
    doc.pages[0].children = [missingRect.id, hiddenRect.id, okRect.id]

    expect(missingImageAssetLayerNames(doc, doc.pages[0].id)).toEqual(['矩形'])
    expect(presentKernelStatus('Image fill has no asset', 'zh-CN', { document: doc, pageId: doc.pages[0].id }))
      .toBe('图片填充缺少图片资源（图层：矩形）')
    expect(presentKernelStatus('Image fill has no asset', 'en', { document: doc, pageId: doc.pages[0].id }))
      .toBe('Image fill is missing its image asset (Layer: 矩形)')

    // Multiple missing-asset layers summarize cleanly with count
    const second = node('rectangle', 0, 120, 80, 80)
    second.name = '封面图'
    second.fills = [{ ...paint('#ffffff'), kind: 'image' }]
    doc.nodes[second.id] = second
    doc.pages[0].children.push(second.id)
    expect(presentKernelStatus('Image fill has no asset', 'zh-CN', { document: doc, pageId: doc.pages[0].id }))
      .toBe('图片填充缺少图片资源（图层：矩形 等 2 个图层）')
    expect(presentKernelStatus('Image fill has no asset', 'en', { document: doc, pageId: doc.pages[0].id }))
      .toBe('Image fill is missing its image asset (Layer: 矩形 and 1 more)')

    // AppStatusFooter localizes the message in zh-CN and en
    const editor = makeEditor(doc)
    editor.set({ message: 'Image fill has no asset' })
    await act(async () => {
      root.render(<AppStatusFooter editor={editor} uiMode="sketch" locale="zh-CN" figmaScreenReader={false} />)
    })
    expect(mount.textContent).toContain('图片填充缺少图片资源')
    expect(mount.textContent).not.toContain('Image fill has no asset')

    await act(async () => {
      root.render(<AppStatusFooter editor={editor} uiMode="sketch" locale="en" figmaScreenReader={false} />)
    })
    expect(mount.textContent).toContain('Image fill is missing its image asset')

    // Rust kernel error literal stays unchanged
    const paintRs = readFileSync(resolve(process.cwd(), '../../design-studio/crates/design-kernel/src/paint.rs'), 'utf8')
    expect(paintRs).toContain('ok_or("Image fill has no asset")')
  })
})
