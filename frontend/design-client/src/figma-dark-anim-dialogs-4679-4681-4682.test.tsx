import { readFileSync } from 'node:fs'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import postcss, { type Declaration, type Rule } from 'postcss'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { useAdaptivePanels } from './AdaptivePanels'
import { AnimationPanel } from './AnimationPanel'
import { createClip } from './animation'
import { Editor } from './engine'
import { figArchive } from './import-fig-archive'
import { importSvg } from './import-svg'
import { interfacePreference } from './interface-preference'
import { blank, node, validateDocument, validateStructure } from './model'
import { motionProductKindForExport, probeDesktopVideoEncode, saveMotionExportBlob } from './motion-export-delivery'
import { operationStatusText } from './operation-status-messages'
import { PluginPanel } from './plugins/PluginPanel'
import { translateProfessional } from './professional-dialog-messages'
import { SettingsDialog } from './SettingsDialog'
import { installDom, installTestGlobals } from './test-dom'
import { ViewControls } from './ViewControls'

const { mockRender } = vi.hoisted(() => ({
  mockRender: vi.fn(async () => ({
    // Valid 1x1 transparent PNG
    bytes: Uint8Array.from([
      0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
      0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
      0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01,
      0x08, 0x06, 0x00, 0x00, 0x00, 0x1f, 0x15, 0xc4, 0x89,
      0x00, 0x00, 0x00, 0x0a, 0x49, 0x44, 0x41, 0x54,
      0x78, 0x9c, 0x63, 0x00, 0x01, 0x00, 0x00, 0x05, 0x00, 0x01,
      0x0d, 0x0a, 0x2d, 0xb4,
      0x00, 0x00, 0x00, 0x00, 0x49, 0x45, 0x4e, 0x44, 0xae, 0x42, 0x60, 0x82,
    ]),
    width: 1,
    height: 1,
  })),
}))

vi.mock('./kernel/client', () => ({
  KernelClient: class {
    render = mockRender
    dispose = vi.fn()
  },
}))

vi.mock('./kernel/Surface', () => ({
  KernelSurface: () => <div data-testid="mock-kernel-surface" />,
}))

const readCss = (rel: string) => postcss.parse(readFileSync(new URL(rel, import.meta.url), 'utf8'))
const normSelector = (rule: Rule) => rule.selector.replace(/\s+/g, ' ').trim()
const declsOf = (rule: Rule) => Object.fromEntries(
  rule.nodes.filter((n): n is Declaration => n.type === 'decl').map(n => [n.prop, n.value]),
)

function parseHexRgb(hex: string): [number, number, number] {
  const clean = hex.trim().replace(/^#/, '')
  const full = clean.length === 3 ? clean.split('').map(c => c + c).join('') : clean
  return [parseInt(full.slice(0, 2), 16), parseInt(full.slice(2, 4), 16), parseInt(full.slice(4, 6), 16)]
}

function relativeLuminance(hex: string): number {
  const lin = parseHexRgb(hex).map(channel => {
    const s = channel / 255
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4
  })
  return 0.2126 * lin[0] + 0.7152 * lin[1] + 0.0722 * lin[2]
}

function contrastRatio(fgHex: string, bgHex: string): number {
  const l1 = relativeLuminance(fgHex)
  const l2 = relativeLuminance(bgHex)
  return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05)
}

function collectVisibleChinese(root: ParentNode): string[] {
  const leaks: string[] = []
  const han = /[\u4e00-\u9fff]/
  const walk = (nodeEl: Node) => {
    if (nodeEl.nodeType === 3) {
      const value = (nodeEl.textContent || '').trim()
      if (value && han.test(value)) leaks.push(value)
      return
    }
    if (nodeEl.nodeType === 1) {
      const el = nodeEl as Element
      for (const attr of ['aria-label', 'title', 'placeholder']) {
        const val = el.getAttribute(attr)
        if (val && han.test(val)) leaks.push(`${attr}=${val}`)
      }
      for (const child of el.childNodes) walk(child)
    }
  }
  walk(root)
  return leaks
}

let dom: ReturnType<typeof installDom>
let mount: HTMLDivElement
let root: Root
let editor: Editor

beforeEach(() => {
  dom = installDom([
    'window', 'document', 'navigator', 'HTMLElement', 'Element', 'HTMLButtonElement',
    'HTMLInputElement', 'HTMLSelectElement', 'Node', 'Event', 'MouseEvent', 'KeyboardEvent',
    'StorageEvent', 'localStorage', 'ResizeObserver',
  ])
  installTestGlobals({
    IS_REACT_ACT_ENVIRONMENT: true,
    ResizeObserver: class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  })
  localStorage.clear()
  interfacePreference.set({ uiMode: 'figma', locale: 'en', sketchAppearance: 'system' })
  mount = document.createElement('div')
  document.body.appendChild(mount)
  root = createRoot(mount)
  const doc = blank('Test Doc')
  const rect = node('rectangle', 10, 20, 120, 80)
  rect.name = 'Card'
  doc.nodes[rect.id] = rect
  doc.pages[0].children.push(rect.id)
  editor = new Editor(doc)
  editor.select([rect.id])
  mockRender.mockClear()
})

afterEach(async () => {
  await act(async () => { root.unmount() })
  editor.dispose()
  interfacePreference.set({ uiMode: 'figma', locale: 'zh-CN', sketchAppearance: 'system' })
  vi.restoreAllMocks()
  dom.window.close()
  vi.unstubAllGlobals()
})

describe('#4679 Figma Dark Mode Contrast, System Theme Sync & Discoverable Appearance', () => {
  test('Figma dark mode CSS achieves WCAG AA contrast for color picker controls, icons, warning banner, and inspector headings', () => {
    const figmaCss = readCss('./figma-editor-workspace.css')
    const findRule = (predicate: (selector: string) => boolean) => {
      const matches: Rule[] = []
      figmaCss.walkRules(rule => {
        if (predicate(normSelector(rule))) matches.push(rule)
      })
      return matches
    }

    // 1. Hex format button is dark surface (#383838) with white ink (#ffffff), NOT white-on-white.
    const hexRules = findRule(s =>
      s.includes(':root[data-figma-appearance="dark"]') &&
      s.includes('.property-color-popover[data-ui-mode="figma"]') &&
      s.includes('.property-color-mode > button'),
    )
    expect(hexRules.length).toBeGreaterThan(0)
    const hexDecls = declsOf(hexRules[0])
    expect(hexDecls.background).toBe('#383838')
    expect(hexDecls.color).toBe('#ffffff')
    expect(contrastRatio(hexDecls.color, hexDecls.background)).toBeGreaterThanOrEqual(4.5)

    // 2. Paint-type tab icons have >= 3:1 contrast on #2c2c2c.
    const kindRules = findRule(s =>
      s === ':root[data-figma-appearance="dark"] .property-color-popover[data-ui-mode="figma"] .property-color-kinds button',
    )
    expect(kindRules).toHaveLength(1)
    expect(contrastRatio(declsOf(kindRules[0]).color, '#2c2c2c')).toBeGreaterThanOrEqual(3)

    // 3. Eyedropper/crosshair/close/add icons have >= 3:1 contrast on #2c2c2c.
    const dropperRules = findRule(s =>
      s.includes(':root[data-figma-appearance="dark"]') &&
      s.includes('.property-color-popover[data-ui-mode="figma"]') &&
      s.includes('.property-color-dropper') &&
      !s.includes(':hover'),
    )
    expect(dropperRules.length).toBeGreaterThan(0)
    expect(contrastRatio(declsOf(dropperRules[0]).color, '#2c2c2c')).toBeGreaterThanOrEqual(3)

    // 4. Contrast warning banner text ("Below AA") has >= 4.5:1 contrast on #2c2c2c.
    const warnRules = findRule(s =>
      s === ':root[data-figma-appearance="dark"] .property-color-popover[data-ui-mode="figma"] .property-color-contrast[data-grade="fail"]',
    )
    expect(warnRules).toHaveLength(1)
    expect(contrastRatio(declsOf(warnRules[0]).color, '#2c2c2c')).toBeGreaterThanOrEqual(4.5)

    // 4b. Plugin warning banners also override to a dark semantic palette with >= 4.5:1 contrast.
    const pluginCss = readCss('./plugins/plugin-panel.css')
    const pluginWarningRules: Rule[] = []
    pluginCss.walkRules(rule => {
      const selector = normSelector(rule)
      if (selector.includes('.plugin-warning-banner') && selector.includes('appearance="dark"')) pluginWarningRules.push(rule)
    })
    expect(pluginWarningRules.some(rule => normSelector(rule).includes('data-figma-appearance="dark"'))).toBe(true)
    expect(pluginWarningRules.some(rule => normSelector(rule).includes('data-sketch-appearance="dark"'))).toBe(true)
    for (const rule of pluginWarningRules) {
      const decls = declsOf(rule)
      expect(contrastRatio(decls.color, decls.background)).toBeGreaterThanOrEqual(4.5)
    }

    // 5. Right-inspector section headings (Position, Layout, Appearance, Fill, Stroke, Effects) have >= 4.5:1 on #2c2c2c.
    const h3Rules = findRule(s =>
      s.includes(':root[data-figma-appearance="dark"]') &&
      s.includes('.properties-content .inspector') &&
      s.includes('h3'),
    )
    expect(h3Rules.length).toBeGreaterThan(0)
    expect(contrastRatio(declsOf(h3Rules[0]).color, '#2c2c2c')).toBeGreaterThanOrEqual(4.5)

    const h4Rules = findRule(s =>
      s.includes(':root[data-figma-appearance="dark"]') &&
      s.includes('.properties-content .inspector h4'),
    )
    expect(h4Rules.length).toBeGreaterThan(0)
    expect(contrastRatio(declsOf(h4Rules[0]).color, '#2c2c2c')).toBeGreaterThanOrEqual(4.5)
  })

  test('Appearance = System syncs data-figma-appearance="dark" in real time when Electron nativeTheme updates', async () => {
    let pushTheme: ((value: { shouldUseDarkColors: boolean; themeSource: 'system' | 'light' | 'dark' }) => void) | null = null
    ;(window as unknown as { coreDesktop?: unknown }).coreDesktop = {
      version: 1,
      getSystemAppearance: vi.fn(async () => ({ status: 'ok' as const, shouldUseDarkColors: false, themeSource: 'system' as const })),
      onSystemAppearanceChange: vi.fn((cb: (value: { shouldUseDarkColors: boolean; themeSource: 'system' | 'light' | 'dark' }) => void) => {
        pushTheme = cb
        return () => { pushTheme = null }
      }),
    }

    function ShellProbe() {
      useAdaptivePanels(true)
      return <div data-testid="probe" />
    }

    await act(async () => { root.render(<ShellProbe />) })
    expect(document.documentElement.getAttribute('data-figma-appearance')).toBeNull()
    expect(pushTheme).not.toBeNull()

    await act(async () => {
      pushTheme?.({ shouldUseDarkColors: true, themeSource: 'dark' })
    })
    expect(document.documentElement.getAttribute('data-figma-appearance')).toBe('dark')

    await act(async () => {
      pushTheme?.({ shouldUseDarkColors: false, themeSource: 'system' })
    })
    expect(document.documentElement.getAttribute('data-figma-appearance')).toBeNull()
  })

  test('Appearance = System also tracks browser prefers-color-scheme matchMedia changes', async () => {
    let darkMatches = false
    const listeners = new Set<(e: MediaQueryListEvent) => void>()
    Object.defineProperty(window, 'matchMedia', {
      configurable: true,
      value: (query: string) => ({
        media: query,
        get matches() { return query.includes('prefers-color-scheme: dark') ? darkMatches : false },
        addEventListener: (_event: string, fn: (e: MediaQueryListEvent) => void) => { listeners.add(fn) },
        removeEventListener: (_event: string, fn: (e: MediaQueryListEvent) => void) => { listeners.delete(fn) },
      }),
    })

    function ShellProbe() {
      useAdaptivePanels(false)
      return <div />
    }

    await act(async () => { root.render(<ShellProbe />) })
    expect(document.documentElement.getAttribute('data-figma-appearance')).toBeNull()

    darkMatches = true
    await act(async () => {
      for (const fn of listeners) fn({ matches: true } as MediaQueryListEvent)
    })
    expect(document.documentElement.getAttribute('data-figma-appearance')).toBe('dark')
  })

  test('Appearance control is discoverable on Settings primary tab and in ViewControls menu while retaining Canvas aids', async () => {
    await act(async () => {
      root.render(
        <>
          <ViewControls editor={editor} size={{ width: 1000, height: 700 }} fit={() => {}} />
          <SettingsDialog editor={editor} onClose={() => {}} />
        </>,
      )
    })

    // Primary (default-open) Settings tab exposes Appearance directly without hunting in Canvas aids.
    const generalTrigger = document.body.querySelector<HTMLButtonElement>('[data-testid="settings-general-appearance"]')
    expect(generalTrigger).not.toBeNull()
    await act(async () => { generalTrigger?.click() })
    const darkOption = document.body.querySelector<HTMLButtonElement>('[data-testid="settings-general-appearance-menu"] [data-value="dark"]')
    expect(darkOption).not.toBeNull()
    await act(async () => { darkOption?.click() })
    expect(interfacePreference.getSnapshot().sketchAppearance).toBe('dark')

    // ViewControls zoom/view menu also exposes Appearance.
    const viewTrigger = mount.querySelector<HTMLButtonElement>('[data-testid="view-menu-appearance"]')
    expect(viewTrigger).not.toBeNull()
    await act(async () => { viewTrigger?.click() })
    const lightOption = document.body.querySelector<HTMLButtonElement>('[data-testid="view-menu-appearance-menu"] [data-value="light"]')
    expect(lightOption).not.toBeNull()
    await act(async () => { lightOption?.click() })
    expect(interfacePreference.getSnapshot().sketchAppearance).toBe('light')

    // Appearance is no longer duplicated on the Canvas aids tab.
    const canvasTab = [...document.body.querySelectorAll<HTMLButtonElement>('.settings-dialog [role="tab"]')]
      .find(btn => btn.textContent === 'Canvas aids')
    expect(canvasTab).not.toBeNull()
    await act(async () => { canvasTab?.click() })
    expect(document.body.querySelector('[data-testid="sketchAppearance"]')).toBeNull()
  })
})

describe('#4681 AnimationPanel Host Export Routing, FFmpeg Probing & Zero EN Chinese Leaks', () => {
  test('saveMotionExportBlob routes all motion formats through desktop exportProductFile without touching showSaveFilePicker', async () => {
    const showSaveFilePicker = vi.fn()
    ;(window as unknown as { showSaveFilePicker?: unknown }).showSaveFilePicker = showSaveFilePicker
    const exportProductFile = vi.fn(async (_req: { kind: string; filename: string; bytes: Uint8Array }) => ({
      status: 'ok' as const,
      displayName: 'motion',
    }))
    ;(window as unknown as { coreDesktop?: unknown }).coreDesktop = { version: 1, exportProductFile }

    const cases: Array<[string, string, string, string]> = [
      ['anim.gif', 'image/gif', '.gif', 'motion-gif'],
      ['anim.png', 'image/apng', '.png', 'motion-apng'],
      ['anim.svg', 'image/svg+xml', '.svg', 'motion-svg'],
      ['anim.zip', 'application/zip', '.zip', 'motion-png-zip'],
      ['anim.mp4', 'video/mp4', '.mp4', 'motion-mp4'],
      ['anim.webm', 'video/webm', '.webm', 'motion-webm'],
    ]
    for (const [filename, mime, ext, expectedKind] of cases) {
      expect(motionProductKindForExport(ext, mime)).toBe(expectedKind)
      const payload = new Uint8Array([1, 2, 3, 4])
      const result = await saveMotionExportBlob(new Blob([payload], { type: mime }), filename, mime, ext, payload)
      expect(result).toBe('saved')
    }
    expect(exportProductFile).toHaveBeenCalledTimes(cases.length)
    expect(showSaveFilePicker).not.toHaveBeenCalled()

    // Cancelled and structured error responses behave cleanly.
    exportProductFile.mockResolvedValueOnce({ status: 'cancelled' } as never)
    expect(await saveMotionExportBlob(new Blob(['GIF89a']), 'anim.gif', 'image/gif', '.gif', new Uint8Array([71, 73, 70]))).toBe('cancelled')

    exportProductFile.mockResolvedValueOnce({ status: 'error', code: 'PRODUCT_EXPORT_REJECTED', message: 'Rejected by host' } as never)
    await expect(
      saveMotionExportBlob(new Blob(['bad']), 'anim.zip', 'application/zip', '.zip', new Uint8Array([1])),
    ).rejects.toThrow('Rejected by host')
  })

  test('AnimationPanel routes GIF / APNG / PNG ZIP / SVG SMIL through exportProductFile, gates MP4/WebM upfront when FFmpeg is missing, and never leaks Chinese in EN mode', async () => {
    const clip = createClip(editor.state.doc, editor.state.page, editor.state.selection, false, 'en')
    editor.change('Add clip', d => { d.animations = [clip] })

    const exportProductFile = vi.fn(async () => ({ status: 'cancelled' as const }))
    const statusFn = vi.fn(async () => ({ status: 'ok' as const, available: false, source: 'missing' as const }))
    const encodeFn = vi.fn()
    ;(window as unknown as { coreDesktop?: unknown }).coreDesktop = {
      version: 1,
      exportProductFile,
      videoEncode: { status: statusFn, encode: encodeFn },
    }

    await act(async () => {
      root.render(<AnimationPanel editor={editor} onClose={() => {}} />)
    })
    await act(async () => { await Promise.resolve() })

    // Verify all 8+ previously leaked Chinese labels are translated to English and ZERO Han leaks exist.
    expect(mount.querySelector('[data-testid="toggle-curve-drawer"]')?.textContent).toBe('Hide curve panel')
    expect(mount.querySelector('[data-testid="export-animation-smil"]')?.textContent).toBe('Export SVG SMIL')
    expect(mount.querySelector('[data-testid="export-animation-gif"]')?.textContent).toBe('Export GIF')
    expect(mount.querySelector('[data-testid="export-animation-apng"]')?.textContent).toBe('Export APNG')
    expect(mount.querySelector('[data-testid="export-animation-zip"]')?.textContent).toBe('Export PNG ZIP')
    const tabTexts = [...mount.querySelectorAll('.animation-timeline-tabs [role="tab"]')].map(el => el.textContent?.trim())
    expect(tabTexts).toEqual(['Keyframe tracks', 'Value graph', 'Speed graph'])
    expect(collectVisibleChinese(mount)).toEqual([])

    // Toggle curve panel -> "Show curve panel" (zero Chinese).
    await act(async () => {
      mount.querySelector<HTMLButtonElement>('[data-testid="toggle-curve-drawer"]')?.click()
    })
    expect(mount.querySelector('[data-testid="toggle-curve-drawer"]')?.textContent).toBe('Show curve panel')
    expect(collectVisibleChinese(mount)).toEqual([])

    // FFmpeg unavailable -> MP4/WebM disabled upfront with clear warning hint, and probeDesktopVideoEncode fails before rendering.
    const mp4Btn = mount.querySelector<HTMLButtonElement>('[data-testid="export-animation-mp4"]')
    const webmBtn = mount.querySelector<HTMLButtonElement>('[data-testid="export-animation-webm"]')
    expect(mp4Btn?.disabled).toBe(true)
    expect(webmBtn?.disabled).toBe(true)
    expect(mount.querySelector('[data-testid="ffmpeg-unavailable-hint"]')?.textContent).toContain('FFmpeg')
    const probe = await probeDesktopVideoEncode()
    expect(probe.ok).toBe(false)
    expect(encodeFn).not.toHaveBeenCalled()

    // Click Export GIF and Export PNG ZIP -> routes through exportProductFile and re-enables buttons after cancellation/error.
    const gifBtn = mount.querySelector<HTMLButtonElement>('[data-testid="export-animation-gif"]')!
    const zipBtn = mount.querySelector<HTMLButtonElement>('[data-testid="export-animation-zip"]')!
    await act(async () => { gifBtn.click() })
    expect(exportProductFile).toHaveBeenCalledWith(expect.objectContaining({ kind: 'motion-gif' }))
    expect(gifBtn.disabled).toBe(false)
    expect(zipBtn.disabled).toBe(false)

    exportProductFile.mockResolvedValueOnce({ status: 'error', code: 'PRODUCT_EXPORT_REJECTED', message: 'Host rejected' } as never)
    await act(async () => { zipBtn.click() })
    expect(exportProductFile).toHaveBeenCalledWith(expect.objectContaining({ kind: 'motion-png-zip' }))
    expect(gifBtn.disabled).toBe(false)
    expect(zipBtn.disabled).toBe(false)

    // SVG SMIL export box Save file button also routes through exportProductFile.
    await act(async () => {
      mount.querySelector<HTMLButtonElement>('[data-testid="export-animation-smil"]')?.click()
    })
    const saveSmil = mount.querySelector<HTMLButtonElement>('[data-testid="save-animation-export"]')!
    await act(async () => { saveSmil.click() })
    expect(exportProductFile).toHaveBeenCalledWith(expect.objectContaining({ kind: 'motion-svg' }))
    expect(saveSmil.disabled).toBe(false)
  })
})

describe('#4682 Figma Dialog Layout & EN Runtime Chinese Leaks', () => {
  test('PluginPanel renders only ONE "Load plugin archive…" button in empty state, and Plugins + Check designs are centered modals', async () => {
    ;(window as unknown as { coreDesktop?: unknown }).coreDesktop = {
      version: 1,
      plugins: {
        list: vi.fn(async () => ({ status: 'ok' as const, plugins: [] })),
        openFolder: vi.fn(),
        openArchive: vi.fn(),
      },
    }

    await act(async () => {
      root.render(<PluginPanel editor={editor} open onClose={() => {}} />)
    })
    await act(async () => { await Promise.resolve() })

    const archiveButtons = [...mount.querySelectorAll('button')].filter(b => b.textContent?.trim() === 'Load plugin archive…')
    expect(archiveButtons).toHaveLength(1)
    expect(archiveButtons[0].closest('footer')).not.toBeNull()
    expect(mount.querySelector('.plugin-empty-actions button')?.textContent?.trim()).toBe('Rescan')

    // Centered modal layout CSS checks for both Plugins and Check designs.
    const pluginCss = readCss('./plugins/plugin-panel.css')
    let pluginBackdropDecls: Record<string, string> = {}
    pluginCss.walkRules(rule => {
      if (rule.parent?.type === 'root' && normSelector(rule) === '.plugin-panel-backdrop') pluginBackdropDecls = declsOf(rule)
    })
    expect(pluginBackdropDecls).toMatchObject({
      display: 'flex',
      'align-items': 'center',
      'justify-content': 'center',
    })

    // Check designs stays side-anchored and non-blocking so recenter and hover
    // preview remain visible and interactive on the canvas (#5061).
    const checkCss = readCss('./check-designs.css')
    let checkBackdropDecls: Record<string, string> = {}
    let checkPanelDecls: Record<string, string> = {}
    checkCss.walkRules(rule => {
      if (rule.parent?.type === 'root' && normSelector(rule) === '.check-designs-backdrop') checkBackdropDecls = declsOf(rule)
      if (rule.parent?.type === 'root' && normSelector(rule) === '.check-designs-panel') checkPanelDecls = declsOf(rule)
    })
    expect(checkBackdropDecls).toMatchObject({
      display: 'flex',
      'align-items': 'flex-start',
      'justify-content': 'flex-end',
      'pointer-events': 'none',
    })
    expect(checkPanelDecls.position).toBe('relative')
    expect(checkPanelDecls['pointer-events']).toBe('auto')
    expect(checkPanelDecls.top).toBeUndefined()
    expect(checkPanelDecls.right).toBeUndefined()
  })

  test('Variant component set naming, Dev Mode guards, and FIG/SVG/model validation errors respect EN locale while keeping ZH intact', () => {
    const han = /[\u4e00-\u9fff]/

    // 1. Variant component set naming in EN vs ZH.
    const makePair = (loc: 'en' | 'zh-CN') => {
      interfacePreference.set({ uiMode: 'figma', locale: loc })
      const d = blank('Variants')
      const a = node('frame', 0, 0, 80, 40)
      a.name = 'State=Default'
      a.component = { variants: {}, properties: {} }
      const b = node('frame', 100, 0, 80, 40)
      b.name = 'State=Hover'
      b.component = { variants: {}, properties: {} }
      d.nodes[a.id] = a
      d.nodes[b.id] = b
      d.pages[0].children = [a.id, b.id]
      const ed = new Editor(d)
      ed.select([a.id, b.id])
      ed.combineVariants()
      const setId = ed.state.selection[0]
      const setNode = ed.state.doc.nodes[setId]
      const firstVariant = ed.state.doc.nodes[a.id].component?.variants
      ed.dispose()
      return { name: setNode.name, firstVariant }
    }
    const enSet = makePair('en')
    expect(enSet.name).toBe('State=Default Component set')
    expect(han.test(enSet.name)).toBe(false)
    expect(enSet.firstVariant).toEqual({ State: 'Default' })

    const zhSet = makePair('zh-CN')
    expect(zhSet.name).toBe('State=Default 组件集')
    expect(zhSet.firstVariant).toEqual({ 状态: '默认' })

    // 2. Dev Mode read-only guards in EN vs ZH.
    expect(operationStatusText('开发模式只能查看，不能修改文档', { raw: '开发模式只能查看，不能修改文档', status: { key: 'devModeReadOnly' } }, 'en'))
      .toBe('Dev Mode is view-only; documents cannot be modified.')
    expect(operationStatusText('开发模式只能查看，不能导入图片', { raw: '开发模式只能查看，不能导入图片', status: { key: 'devModeCannotImportImages' } }, 'en'))
      .toBe('Dev Mode is view-only; images cannot be imported.')
    expect(translateProfessional('开发模式只能查看，不能修改文档', 'en'))
      .toBe('Dev Mode is view-only; documents cannot be modified.')
    expect(operationStatusText('开发模式只能查看，不能修改文档', { raw: '开发模式只能查看，不能修改文档', status: { key: 'devModeReadOnly' } }, 'zh-CN'))
      .toBe('开发模式只能查看，不能修改文档')

    // 3. Corrupt FIG, XXE SVG, malformed SVG, >64 nesting, invalid node data in EN and ZH.
    interfacePreference.set({ locale: 'en' })
    const catchMsg = (fn: () => unknown) => {
      try { fn(); return '' }
      catch (err) { return err instanceof Error ? err.message : String(err) }
    }

    const figEn = catchMsg(() => figArchive(new Uint8Array([1, 2, 3, 4])))
    expect(figEn).toBe('Invalid FIG archive: Missing ZIP32 end-of-central-directory record')
    expect(han.test(figEn)).toBe(false)

    const xxeSvgEn = catchMsg(() => importSvg('<!DOCTYPE svg [<!ENTITY xxe "bad">]><svg xmlns="http://www.w3.org/2000/svg"/>'))
    expect(xxeSvgEn).toBe('Unsupported SVG size or declaration.')
    expect(han.test(xxeSvgEn)).toBe(false)

    const badSvgEn = catchMsg(() => importSvg('<svg><unclosed></svg>'))
    expect(badSvgEn).toBe('Invalid SVG XML format; unable to import.')
    expect(han.test(badSvgEn)).toBe(false)

    const deepDoc = blank('Deep')
    let parentId: string | null = null
    for (let depth = 0; depth <= 66; depth++) {
      const f = node('frame', 0, 0, 10, 10)
      deepDoc.nodes[f.id] = f
      if (parentId) deepDoc.nodes[parentId].children.push(f.id)
      else deepDoc.pages[0].children.push(f.id)
      parentId = f.id
    }
    const deepEn = catchMsg(() => validateStructure(deepDoc))
    expect(deepEn).toBe('Layers can be nested at most 64 levels deep; this change was not applied.')
    expect(han.test(deepEn)).toBe(false)

    const badDoc = blank('Bad')
    const badId = '00000000-0000-4000-8000-000000000001'
    ;(badDoc.nodes as Record<string, unknown>)[badId] = null
    badDoc.pages[0].children = [badId]
    const nodeEn = catchMsg(() => validateDocument(badDoc))
    expect(nodeEn).toBe(`Invalid layer data: ${badId}`)
    expect(han.test(nodeEn)).toBe(false)

    // Worker-originated Chinese error strings also translate cleanly via translateProfessional(..., 'en').
    for (const zh of [
      '无效 FIG 归档：缺少 ZIP32 目录尾记录',
      'SVG 大小或声明不受支持',
      'SVG XML 格式无效，无法导入',
      '图层嵌套最多支持 64 层；本次操作未应用',
      `图层数据无效：${badId}`,
    ]) {
      const translated = translateProfessional(zh, 'en')
      expect(han.test(translated), zh).toBe(false)
      expect(translated).not.toBe(zh)
    }

    // ZH mode preserves original Chinese messages so all existing ZH-default tests stay green.
    interfacePreference.set({ locale: 'zh-CN' })
    expect(catchMsg(() => figArchive(new Uint8Array([1, 2, 3, 4])))).toBe('无效 FIG 归档：缺少 ZIP32 目录尾记录')
    expect(catchMsg(() => importSvg('<!DOCTYPE svg [<!ENTITY xxe "bad">]><svg xmlns="http://www.w3.org/2000/svg"/>'))).toBe('SVG 大小或声明不受支持')
    expect(catchMsg(() => importSvg('<svg><unclosed></svg>'))).toBe('SVG XML 格式无效，无法导入')
    expect(catchMsg(() => validateStructure(deepDoc))).toBe('图层嵌套最多支持 64 层；本次操作未应用')
    expect(catchMsg(() => validateDocument(badDoc))).toBe(`图层数据无效：${badId}`)
  })
})
