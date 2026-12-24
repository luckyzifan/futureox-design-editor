// @vitest-environment jsdom
import { act, useSyncExternalStore } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { Editor } from './engine'
import { blank, node, uid } from './model'
import { DevInspector } from './DevInspector'
import { devBoxModel, devHandoffCode } from './dev-handoff'
import { ReviewsPanel } from './ReviewsPanel'
import { resetFigmaDevMode, setFigmaDevMode } from './figma-dev-mode'
import { TOOL_COMMANDS, localizedToolCommands } from './tool-registry'
import { propertyUnit } from './numeric-expression'
import { NumberField } from './fields'
import { PendingEditContext } from './pending-edit-context'
import { devUnitPreference, pxToRulerUnit, rulerUnitPreference, rulerUnitToPx } from './ruler-units'
import { interfacePreference, sketchCommandBarCombo } from './interface-preference'
import { sketchLayerPreference } from './sketch-layer-preference'
import { formatShortcutCombo, resolveShortcut, shortcutBindings, type ShortcutContext, type ShortcutKey } from './shortcut-profiles'
import { ShortcutReference, shortcutReferenceGroup, shortcutReferenceTitle } from './ShortcutReference'
import { closeShortcutReference, requestShortcutReference } from './shortcut-reference-session'
import { dispatchEditorShortcut } from './editor-shortcuts'
import { SettingsDialog } from './SettingsDialog'
import { KeyboardProfileSettings } from './KeyboardProfileSettings'
import { shortcutPreference } from './shortcut-preference'

let root: Root | undefined
let editor: Editor | undefined

beforeEach(() => {
  interfacePreference.reset()
  sketchLayerPreference.reset()
  shortcutPreference.set('figma-like')
  rulerUnitPreference.reset()
  devUnitPreference.reset()
  resetFigmaDevMode()
  closeShortcutReference()
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  if (typeof globalThis.ResizeObserver !== 'function') {
    globalThis.ResizeObserver = class { observe() {} unobserve() {} disconnect() {} } as typeof ResizeObserver
  }
})

afterEach(() => {
  act(() => root?.unmount())
  root = undefined
  editor?.dispose()
  editor = undefined
  document.body.innerHTML = ''
  closeShortcutReference()
  resetFigmaDevMode()
  rulerUnitPreference.reset()
  devUnitPreference.reset()
  sketchLayerPreference.reset()
  interfacePreference.reset()
  vi.restoreAllMocks()
})

function keyEvent(k: string, extra: Partial<ShortcutKey> = {}): ShortcutKey {
  return {
    key: k,
    code: k.length === 1 && /[a-z]/i.test(k) ? `Key${k.toUpperCase()}` : k,
    ctrlKey: false,
    metaKey: false,
    altKey: false,
    shiftKey: false,
    repeat: false,
    isComposing: false,
    defaultPrevented: false,
    ...extra,
  }
}

describe('#2687 Dev Mode annotations, physical units, and measurement precision', () => {
  test('cross-page moveLayersToPage updates review.pageId and preserves annotations when source page is deleted', () => {
    const doc = blank('Cross-page reviews')
    doc.schemaVersion = 10
    const p1 = doc.pages[0].id
    const p2 = { id: uid(), name: 'Page 2', children: [] as string[], background: '#ffffff' }
    doc.pages.push(p2)
    const group = node('group', 10, 10, 120, 80)
    const child = node('rectangle', 5, 5, 80, 40)
    group.children = [child.id]
    doc.nodes[group.id] = group
    doc.nodes[child.id] = child
    doc.pages[0].children = [group.id]
    doc.reviews = [{
      id: uid(),
      pageId: p1,
      nodeId: child.id,
      position: { x: 10, y: 10 },
      kind: 'annotation',
      resolved: false,
      messages: [{ id: uid(), author: 'Tester', text: 'Keep across pages', createdAt: 1 }],
    }]

    const ed = new Editor(doc)
    editor = ed
    expect(ed.moveLayersToPage(p2.id, [group.id])).toBe(true)
    expect(ed.state.doc.reviews).toHaveLength(1)
    expect(ed.state.doc.reviews![0].pageId).toBe(p2.id)

    // Deleting source page p1 must NOT destroy the moved child's annotation!
    ed.removePage(p1)
    expect(ed.state.doc.nodes[child.id]).toBeDefined()
    expect(ed.state.doc.reviews).toHaveLength(1)
    expect(ed.state.doc.reviews![0].messages[0].text).toBe('Keep across pages')
  })

  test('DevInspector displays & creates annotations with categories/pinned properties and has no duplicate set-tool-annotate', () => {
    // 1. tool-registry deduplication check
    expect(TOOL_COMMANDS.filter(c => c.id === 'set-tool-annotate')).toHaveLength(1)

    // 2. DevInspector shows existing layer annotations AND lets Dev Mode add new annotations
    const doc = blank('Dev Annotations')
    doc.schemaVersion = 10
    const rect = node('rectangle', 20, 20, 120, 48)
    rect.name = 'Primary CTA'
    doc.nodes[rect.id] = rect
    doc.pages[0].children = [rect.id]
    doc.reviews = [{
      id: uid(),
      pageId: doc.pages[0].id,
      nodeId: rect.id,
      position: { x: 10, y: 10 },
      kind: 'annotation',
      resolved: false,
      category: { id: 'development', label: 'Development', color: '#0d99ff' },
      properties: ['width', 'height'],
      messages: [{ id: uid(), author: 'Designer', text: 'Use 48px touch target', createdAt: 1 }],
    }]
    const ed = new Editor(doc)
    editor = ed
    ed.select([rect.id])
    setFigmaDevMode(true)
    const host = document.createElement('div')
    document.body.append(host)
    root = createRoot(host)

    function Host() {
      const snap = useSyncExternalStore(ed.subscribe, ed.panelSnapshot)
      return <DevInspector editor={ed} document={snap.doc} page={snap.page} selection={snap.selection} locale="zh-CN" syntax="css" onSyntaxChange={() => {}} />
    }
    act(() => { root!.render(<Host />) })

    expect(host.textContent).toContain('Use 48px touch target')
    expect(host.querySelector('[data-testid="annotation-category-badge"]')?.textContent).toContain('开发')
    expect(host.querySelector('[data-testid="annotation-pinned-properties"]')?.textContent).toContain('width: 120px')

    // Create a new annotation directly from DevInspector
    const textarea = host.querySelector<HTMLTextAreaElement>('[data-testid="dev-annotation-composer"] textarea')!
    const setVal = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!
    act(() => {
      setVal.call(textarea, 'Added in Dev Mode')
      textarea.dispatchEvent(new Event('input', { bubbles: true }))
    })
    act(() => {
      textarea.closest('form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
    })
    expect(ed.state.doc.reviews).toHaveLength(2)
    expect(ed.state.doc.reviews![1].kind).toBe('annotation')
    expect(ed.state.doc.reviews![1].messages[0].text).toBe('Added in Dev Mode')
  })

  test('ReviewsPanel labels annotations as 标注 rather than 评论', () => {
    const doc = blank('Review Labels')
    const ed = new Editor(doc)
    editor = ed
    ed.set({ tool: 'annotate' })
    const host = document.createElement('div')
    document.body.append(host)
    root = createRoot(host)
    act(() => { root!.render(<ReviewsPanel editor={ed} />) })
    expect(host.querySelector('.panel-title strong')?.textContent).toBe('标注')
    expect(host.textContent).toContain('点击画布放置标注')
  })

  test('DevInspector & devHandoffCode apply 2x ancestor scale and support px/rem/pt/dp + ruler unit conversion', () => {
    const doc = blank('Scaled Dev 2x')
    const group = node('group', 20, 300, 100, 50)
    group.transform = [2, 0, 0, 2, 20, 300]
    const text = node('text', 0, 0, 100, 50)
    text.name = 'Scaled Label'
    text.text = 'Hello'
    text.fontSize = 12
    group.children = [text.id]
    doc.nodes[group.id] = group
    doc.nodes[text.id] = text
    doc.pages[0].children = [group.id]

    const box = devBoxModel(text, doc)
    expect(box.width).toBe(200)
    expect(box.height).toBe(100)

    const css = devHandoffCode(doc, doc.pages[0].id, [text.id], 'css', 'px')
    expect(css.text).toContain('width:200px')
    expect(css.text).toContain('height:100px')
    expect(css.text).toContain('font-size:24px')

    const cssRem = devHandoffCode(doc, doc.pages[0].id, [text.id], 'css', 'rem')
    expect(cssRem.text).toContain('width:12.5rem')
    expect(cssRem.text).toContain('font-size:1.5rem')

    const swift = devHandoffCode(doc, doc.pages[0].id, [text.id], 'swiftui', 'px')
    expect(swift.text).toContain('.frame(width: 200, height: 100)')
    expect(swift.text).toContain('.font(.system(size: 24))')

    // Render DevInspector and check reported Width/Height/Font size
    const ed = new Editor(doc)
    editor = ed
    const host = document.createElement('div')
    document.body.append(host)
    root = createRoot(host)
    act(() => {
      root!.render(<DevInspector editor={ed} document={doc} page={doc.pages[0].id} selection={[text.id]} locale="zh-CN" syntax="css" onSyntaxChange={() => {}} />)
    })
    const dts = [...host.querySelectorAll('dl > div')].map(el => [el.querySelector('dt')?.textContent, el.querySelector('dd')?.textContent])
    expect(dts).toContainEqual(['宽度', '200'])
    expect(dts).toContainEqual(['高度', '100'])
    expect(dts).toContainEqual(['字号', '24'])

    // Physical ruler units conversions
    expect(rulerUnitToPx(72, 'pt')).toBeCloseTo(96, 9)
    expect(pxToRulerUnit(96, 'in')).toBeCloseTo(1, 9)
    expect(rulerUnitToPx(25.4, 'mm')).toBeCloseTo(96, 6)
  })

  test('English propertyUnit() matches spatial/angle labels and NumberField arrow nudge preserves 10mm precision', () => {
    expect(propertyUnit('Step X offset')).toBe('length')
    expect(propertyUnit('Step Y offset')).toBe('length')
    expect(propertyUnit('Step rotation (deg)')).toBe('angle')
    expect(propertyUnit('Pivot X (parent)')).toBe('length')
    expect(propertyUnit('Stroke weight')).toBe('length')

    const mm10 = 960 / 25.4 // 37.79527559055118
    const doc = blank('Precision')
    const boxNode = node('rectangle', 0, 0, mm10, 40)
    doc.nodes[boxNode.id] = boxNode
    doc.pages[0].children = [boxNode.id]
    const ed = new Editor(doc)
    editor = ed
    const host = document.createElement('div')
    document.body.append(host)
    root = createRoot(host)
    const renderField = () => act(() => {
      root!.render(
        <PendingEditContext.Provider value={ed}>
          <NumberField
            label="W"
            value={ed.state.doc.nodes[boxNode.id].width}
            unit="length"
            onChange={v => ed.change('改宽度', d => { d.nodes[boxNode.id].width = v })}
          />
        </PendingEditContext.Provider>,
      )
    })
    renderField()
    const input = host.querySelector<HTMLInputElement>('input[aria-label="W"]')!
    act(() => { input.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowUp', bubbles: true, cancelable: true })) })
    expect(ed.state.doc.nodes[boxNode.id].width).toBeCloseTo(mm10 + 1, 10)
    renderField()
    act(() => { input.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true, cancelable: true })) })
    expect(ed.state.doc.nodes[boxNode.id].width).toBeCloseTo(mm10, 10)
  })
})

describe('#2688 shortcut conflicts, Settings dialog, and ShortcutReference', () => {
  test('Figma US letter spacing uses Alt+,/. (no Mod+, Settings collision), macOS renders ⌘+, and reserved Command Bar combos are rejected', () => {
    const macFigma: ShortcutContext = { profile: 'figma-like', platform: 'mac', desktop: true, uiMode: 'figma', keyboardLayout: 'us-qwerty' }
    expect(resolveShortcut(keyEvent(',', { code: 'Comma', metaKey: true }), macFigma)?.command).not.toBe('decrease-letter-spacing')
    expect(resolveShortcut(keyEvent(',', { code: 'Comma', altKey: true }), macFigma)?.command).toBe('decrease-letter-spacing')
    expect(resolveShortcut(keyEvent('.', { code: 'Period', altKey: true }), macFigma)?.command).toBe('increase-letter-spacing')

    expect(formatShortcutCombo('Mod++', 'mac')).toBe('⌘+')
    expect(formatShortcutCombo('Mod+Alt++', 'mac')).toBe('⌥⌘+')

    for (const reserved of ['Mod+Q', 'Mod+W', 'Mod+C', 'Mod+Z', 'Mod+V', 'Mod+D', 'Mod+G', 'Mod+J', 'Mod+Alt+P']) {
      expect(sketchCommandBarCombo(reserved), reserved).toBe('Mod+K')
    }
    expect(sketchCommandBarCombo('Mod+Alt+D')).toBe('Mod+Alt+D')
  })

  test('SettingsDialog Reset Defaults resets sketchLayerPreference and KeyboardProfileSettings reflects uiMode/layout', () => {
    sketchLayerPreference.set({ distributionPolicy: 'subpixels', flattenBitmapScale: 3 })
    expect(sketchLayerPreference.getSnapshot()).toEqual({
      distributionPolicy: 'subpixels', flattenBitmapScale: 3, duplicateOffset: false, renameDuplicates: true,
    })

    const ed = new Editor(blank('Settings Reset'))
    editor = ed
    const host = document.createElement('div')
    document.body.append(host)
    root = createRoot(host)
    act(() => { root!.render(<SettingsDialog editor={ed} onClose={() => {}} />) })
    const resetBtn = [...document.querySelectorAll('button')].find(b => b.textContent?.includes('恢复偏好默认值'))!
    expect(resetBtn).toBeDefined()
    act(() => { resetBtn.click() })
    expect(sketchLayerPreference.getSnapshot()).toEqual({
      distributionPolicy: 'ask', flattenBitmapScale: 2, duplicateOffset: false, renameDuplicates: true,
    })

    // KeyboardProfileSettings uses uiMode & figmaKeyboardLayout in context
    interfacePreference.set({ uiMode: 'figma', figmaKeyboardLayout: 'de-qwertz' })
    act(() => { root!.render(<KeyboardProfileSettings />) })
    expect(host.textContent).toContain('P')
  })

  test('#3295 #3296 settings shortcut descriptions follow the current platform', async () => {
    const ed = new Editor(blank('Platform shortcut descriptions'))
    editor = ed
    const host = document.createElement('div')
    document.body.append(host)
    root = createRoot(host)
    const originalPlatform = Object.getOwnPropertyDescriptor(navigator, 'platform')
    const keyboardHelp = () => document.querySelector('.keyboard-profile-settings > small[id]')!.textContent!
    const wheelHelp = () => document.querySelector('[id$="-wheel-help"]')!.textContent!
    const duplicateHelp = () => document.querySelector('[data-testid="sketch-duplicate-rename"]')!.closest('label')!.nextElementSibling!.textContent!
    try {
      Object.defineProperty(navigator, 'platform', { configurable: true, value: 'Linux x86_64' })
      await act(async () => {
        interfacePreference.set({ uiMode: 'figma' })
        root!.render(<SettingsDialog editor={ed} onClose={() => {}} />)
      })
      expect(keyboardHelp()).toContain('桌面 Figma 方案用 Ctrl F 打开左侧查找')
      expect(wheelHelp()).toContain('Ctrl＋滚轮')
      expect(keyboardHelp()).not.toContain('Ctrl / ⌘')
      expect(wheelHelp()).not.toContain('Ctrl / ⌘')
      await act(async () => {
        interfacePreference.set({ uiMode: 'sketch' })
        root!.render(<SettingsDialog editor={ed} onClose={() => {}} />)
      })
      expect(duplicateHelp()).toContain('作用于 Ctrl+D 等复制命令')

      Object.defineProperty(navigator, 'platform', { configurable: true, value: 'MacIntel' })
      await act(async () => { root!.render(<SettingsDialog editor={ed} onClose={() => {}} />) })
      expect(keyboardHelp()).toContain('桌面 Figma 方案用 ⌘ F 打开左侧查找')
      expect(wheelHelp()).toContain('⌘＋滚轮')
      expect(duplicateHelp()).toContain('作用于 ⌘D 等复制命令')
    } finally {
      if (originalPlatform) Object.defineProperty(navigator, 'platform', originalPlatform)
      else Reflect.deleteProperty(navigator, 'platform')
    }
  })

  test('ShortcutReference has zero leaked English slugs in zh-CN, deduplicates Sketch macOS badges, categorizes view commands, tracks Sketch usage, and hides Figma layout tab in Sketch mode', async () => {
    // 1. Scan EVERY command across all profiles/modes/platforms/layouts in
    //    every interface language: a command title must never fall back to the
    //    raw slug form (#5817, regression #2688).
    const allCommands = new Set<string>()
    for (const profile of ['figma-like', 'sketch-like'] as const)
      for (const uiMode of ['figma', 'sketch'] as const)
        for (const platform of ['mac', 'windows', 'linux'] as const)
          for (const desktop of [true, false])
            for (const figmaDraw of [true, false])
              for (const keyboardLayout of ['us-qwerty', 'de-qwertz'] as const)
                for (const b of shortcutBindings({ profile, uiMode, platform, desktop, figmaDraw, keyboardLayout }))
                  allCommands.add(b.command)
    const leaked: string[] = []
    for (const locale of ['zh-CN', 'en'] as const) {
      const tools = new Map<string, string>()
      for (const t of localizedToolCommands(locale)) if (!tools.has(t.id)) tools.set(t.id, t.label)
      for (const cmd of allCommands) {
        const label = shortcutReferenceTitle(cmd as any, locale, tools)
        if (label === cmd.replaceAll('-', ' ') || /^[a-z0-9 ]+$/.test(label)) leaked.push(`${locale} → ${cmd}: "${label}"`)
      }
    }
    expect(leaked, leaked.join('; ')).toEqual([])

    // 2. All 9 view shortcuts belong in 'view' group (not 'edit')
    for (const cmd of [
      'toggle-rulers', 'toggle-grid', 'toggle-overview', 'toggle-pixel-preview',
      'toggle-left-sidebar', 'toggle-right-inspector', 'toggle-layout-guides', 'toggle-outlines', 'figma-show-comments',
    ]) {
      expect(shortcutReferenceGroup(cmd), cmd).toBe('view')
    }

    // 3. Sketch mode hides 'layout' tab, deduplicates formatted kbd badges, and lights up 'used' after Sketch shortcut dispatch!
    vi.spyOn(navigator, 'platform', 'get').mockReturnValue('MacIntel')
    interfacePreference.set({ uiMode: 'sketch', locale: 'zh-CN' })
    const doc = blank('Sketch Shortcut Ref')
    const r = node('rectangle', 0, 0, 100, 100)
    doc.nodes[r.id] = r
    doc.pages[0].children = [r.id]
    const ed = new Editor(doc)
    editor = ed
    ed.select([r.id])

    // Dispatch a Sketch shortcut (e.g. 'r' -> set-tool-rectangle) and verify usage is recorded
    await dispatchEditorShortcut(
      ed,
      { ...keyEvent('r', { code: 'KeyR' }), target: null, preventDefault() {} },
      { profile: 'sketch-like', platform: 'mac', desktop: true, uiMode: 'sketch' },
    )

    requestShortcutReference(null)
    const host = document.createElement('div')
    document.body.append(host)
    root = createRoot(host)
    act(() => { root!.render(<ShortcutReference />) })

    // Figma keyboard layout tab must be hidden in Sketch mode
    const tabLabels = [...host.querySelectorAll('[role="tab"]')].map(t => t.textContent)
    expect(tabLabels).not.toContain('布局')

    // Used indicator lit up for Sketch tool shortcut
    const rectRow = host.querySelector('[data-shortcut-command="set-tool-rectangle"]')
    expect(rectRow?.querySelector('kbd')?.getAttribute('data-used')).toBe('true')

    // Switch to 'edit' tab and confirm no duplicate <kbd>⌥⌘=</kbd> or <kbd>⌥⌘-</kbd> badges!
    const editTab = [...host.querySelectorAll<HTMLButtonElement>('[role="tab"]')].find(t => t.textContent === '编辑与选区')!
    act(() => { editTab.click() })
    for (const cmd of ['increase-font-size', 'decrease-font-size']) {
      const kbds = [...host.querySelectorAll(`[data-shortcut-command="${cmd}"] kbd`)].map(k => k.textContent)
      expect(new Set(kbds).size, `${cmd}: ${kbds.join(',')}`).toBe(kbds.length)
      expect(kbds.some(k => k?.includes('++'))).toBe(false)
    }
  })
})
