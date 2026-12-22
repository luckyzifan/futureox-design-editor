// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { setProgressiveMode, setProgressiveRadius } from './blur-settings'
import { CommandSearch } from './CommandSearch'
import { commandSearchEntries, runCommandSearch } from './command-search'
import { closeCommandSearch, requestCommandSearch } from './command-search-session'
import { generateDevCode } from './dev-codegen'
import { DevInspector } from './DevInspector'
import { emptySystem } from './design-system'
import { Editor } from './engine'
import { Inspector } from './Inspector'
import { interfacePreference } from './interface-preference'
import { blank, effect, node, paint, stroke } from './model'
import { MultiStylePanel } from './MultiStylePanel'
import { ShortcutReference } from './ShortcutReference'
import { closeShortcutReference, requestShortcutReference, shortcutReferenceOpen } from './shortcut-reference-session'

let root: Root
let mount: HTMLDivElement
const editors: Editor[] = []

function makeEditor(title = 'Wave4C') {
  const editor = new Editor(blank(title))
  editors.push(editor)
  return editor
}

beforeEach(() => {
  ;(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true
  if (typeof globalThis.ResizeObserver === 'undefined') {
    ;(globalThis as Record<string, unknown>).ResizeObserver = class {
      observe() {}
      unobserve() {}
      disconnect() {}
    }
  }
  interfacePreference.reset()
  interfacePreference.set({ uiMode: 'figma', locale: 'zh-CN' })
  mount = document.createElement('div')
  document.body.append(mount)
  root = createRoot(mount)
})

afterEach(async () => {
  await act(async () => { root.unmount() })
  mount.remove()
  closeCommandSearch()
  closeShortcutReference(false)
  for (const editor of editors.splice(0)) editor.dispose()
  interfacePreference.reset()
  vi.restoreAllMocks()
})

function setInputValue(input: HTMLInputElement, value: string) {
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!
  setter.call(input, value)
  input.dispatchEvent(new Event('input', { bubbles: true }))
  input.dispatchEvent(new Event('change', { bubbles: true }))
}

describe('#5122 Figma Effects inspector (single & multi) and progressive blur', () => {
  test('single and multi Figma effect menus exclude Sketch-only effects and multi menu has no redundant + Add option', async () => {
    const editor = makeEditor('EffectsMenu')
    const r1 = node('rectangle', 0, 0, 100, 100)
    const r2 = node('rectangle', 120, 0, 100, 100)
    editor.change('add', d => {
      d.nodes[r1.id] = r1; d.nodes[r2.id] = r2
      d.pages[0].children.push(r1.id, r2.id)
    })

    // Single selection Inspector
    editor.select([r1.id])
    await act(async () => { root.render(<Inspector editor={editor} />) })
    const singleTrigger = document.querySelector<HTMLButtonElement>('.figma-effects-add-trigger')!
    await act(async () => { singleTrigger.click() })
    const singleLabels = [...document.querySelectorAll('[role="menuitem"]')].map(el => el.textContent?.trim())
    for (const forbidden of ['颜色调整', '高斯模糊', '运动模糊', '缩放模糊']) {
      expect(singleLabels).not.toContain(forbidden)
    }

    // Multi selection MultiStylePanel
    editor.select([r1.id, r2.id])
    await act(async () => {
      root.render(<MultiStylePanel editor={editor} nodes={[editor.state.doc.nodes[r1.id], editor.state.doc.nodes[r2.id]]} field="effects" />)
    })
    const multiTrigger = document.querySelector<HTMLButtonElement>('[data-testid="multi-effect-add"]')!
    await act(async () => { multiTrigger.click() })
    const menu = document.querySelector<HTMLElement>('[data-testid="multi-effect-add-menu"]')!
    const multiLabels = [...menu.querySelectorAll('[role="option"]')].map(el => el.textContent?.trim())
    expect(multiLabels).not.toContain('＋ 添加')
    for (const forbidden of ['颜色调整', '高斯模糊', '运动模糊', '缩放模糊']) {
      expect(multiLabels).not.toContain(forbidden)
    }

    // Multi-selection adding Glass applies Figma glass preset & translucent fill
    const glassOption = [...menu.querySelectorAll<HTMLButtonElement>('[role="option"]')].find(el => el.textContent?.trim() === '玻璃')!
    await act(async () => { glassOption.click() })
    expect(editor.state.doc.nodes[r1.id].effects[0].kind).toBe('glass')
    expect(editor.state.doc.nodes[r1.id].effects[0].glass).toBeTruthy()
    expect(editor.state.doc.nodes[r1.id].fills[0].opacity).toBeLessThan(1)
  })

  test('multi-selection noise hides bogus blur field and keeps amount & noise.density in sync', async () => {
    const editor = makeEditor('MultiNoise')
    const r1 = node('rectangle', 0, 0, 100, 100); r1.effects = [effect('noise')]
    const r2 = node('rectangle', 120, 0, 100, 100); r2.effects = [effect('noise')]
    editor.change('add', d => {
      d.nodes[r1.id] = r1; d.nodes[r2.id] = r2
      d.pages[0].children.push(r1.id, r2.id)
    })
    editor.select([r1.id, r2.id])

    await act(async () => {
      root.render(<MultiStylePanel editor={editor} nodes={[editor.state.doc.nodes[r1.id], editor.state.doc.nodes[r2.id]]} field="effects" />)
    })

    const labels = [...document.querySelectorAll('label, input')].map(el => el.getAttribute('aria-label') || el.textContent || '')
    expect(labels.some(t => t.includes('模糊'))).toBe(false)

    const amountInput = [...document.querySelectorAll<HTMLInputElement>('input')].find(el => (el.getAttribute('aria-label') || '').includes('幅度'))!
    expect(amountInput).toBeTruthy()
    await act(async () => {
      setInputValue(amountInput, '50')
      amountInput.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }))
    })
    expect(editor.state.doc.nodes[r1.id].effects[0].amount).toBeCloseTo(0.5, 6)
    expect(editor.state.doc.nodes[r1.id].effects[0].noise?.density).toBeCloseTo(0.5, 6)
  })

  test('switching progressive blur back to uniform preserves non-zero start radius when end is 0', () => {
    const blur = effect('blur')
    blur.radius = 12
    setProgressiveMode(blur, true, 200, 200)
    setProgressiveRadius(blur, 'startCount', 40)
    setProgressiveRadius(blur, 'endCount', 0)
    setProgressiveMode(blur, false, 200, 200)
    expect(blur.gradientBlur).toBeUndefined()
    expect(blur.radius).toBe(40)
  })
})

describe('#5123 CommandSearch (⌘K) and ShortcutReference (?)', () => {
  test('empty selection disables selection-dependent commands and hides empty groups like Effects from filter menu', async () => {
    const editor = makeEditor('CmdEmpty')
    const ctx = { profile: 'figma-like' as const, platform: 'mac' as const, desktop: true, uiMode: 'figma' as const }
    const entries = commandSearchEntries(editor, ctx, 'zh-CN')

    for (const id of ['convert-frame', 'convert-group', 'toggle-aspect-ratio-lock', 'hide-other-layers', 'copy-as-text', 'set-default-properties', 'pack-horizontal', 'tidy-selection']) {
      const entry = entries.find(item => item.id === id)
      expect(entry, `missing ${id}`).toBeTruthy()
      expect(entry!.disabled, `${id} should be disabled on empty selection`).toBe(true)
    }

    requestCommandSearch(null, 'commands')
    await act(async () => { root.render(<CommandSearch editor={editor} />) })
    const filterBtn = document.querySelector<HTMLButtonElement>('.command-search-filter')!
    await act(async () => { filterBtn.click() })
    const filterItems = [...document.querySelectorAll('[role="menuitemradio"]')].map(el => el.textContent?.trim())
    expect(filterItems).not.toContain('效果')
  })

  test('applying a shared fill style through ⌘K clears conflicting color variable bindings', async () => {
    const editor = makeEditor('CmdStyle')
    const rect = node('rectangle', 0, 0, 100, 100)
    rect.fills = [paint('#0066ff')]
    editor.change('setup', d => {
      d.nodes[rect.id] = rect
      d.pages[0].children.push(rect.id)
      const sys = (d.designSystem = emptySystem())
      sys.collections.c1 = { name: 'Theme', modes: ['Light'], defaultMode: 'Light' }
      sys.variables.vBlue = { name: 'BrandBlue', collection: 'c1', kind: 'color', values: { Light: '#0066ff' } }
      sys.styles.sRed = { name: 'BrandRed', kind: 'paint', value: [paint('#ff0000')] }
      d.nodes[rect.id].bindings = { 'fills.0.color': 'vBlue' }
    })
    editor.select([rect.id])

    const ctx = { profile: 'figma-like' as const, platform: 'mac' as const, desktop: true, uiMode: 'figma' as const }
    const styleEntry = commandSearchEntries(editor, ctx, 'zh-CN').find(e => e.action.kind === 'apply-style' && e.action.styleId === 'sRed')!
    expect(styleEntry).toBeTruthy()
    await runCommandSearch(editor, styleEntry, ctx)

    const updated = editor.state.doc.nodes[rect.id]
    expect(updated.styleRefs?.fills).toBe('sRed')
    expect(updated.bindings?.['fills.0.color']).toBeUndefined()
    expect(updated.fills[0].color).toBe('#ff0000')
  })

  test('ShortcutReference searches across tabs while on Layout tab and closes on Ctrl+Shift+/', async () => {
    requestShortcutReference(null)
    await act(async () => { root.render(<ShortcutReference />) })
    expect(shortcutReferenceOpen()).toBe(true)

    const layoutTab = [...document.querySelectorAll<HTMLButtonElement>('[role="tab"]')].find(el => el.textContent?.trim() === '布局')!
    await act(async () => { layoutTab.click() })
    expect(document.querySelector('dl')).toBeNull()

    const search = document.querySelector<HTMLInputElement>('.shortcut-reference-search')!
    await act(async () => { setInputValue(search, '复制') })
    expect(document.querySelectorAll('.shortcut-reference dl > div').length).toBeGreaterThan(0)

    const toolsTab = [...document.querySelectorAll<HTMLButtonElement>('[role="tab"]')].find(el => el.textContent?.trim() === '工具')!
    toolsTab.focus()
    await act(async () => {
      toolsTab.dispatchEvent(new KeyboardEvent('keydown', { key: '?', code: 'Slash', ctrlKey: true, shiftKey: true, bubbles: true, cancelable: true }))
    })
    expect(shortcutReferenceOpen()).toBe(false)
  })
})

describe('#5124 Dev Mode codegen (Copy as HTML, Tailwind outline, SCSS rem & 2x)', () => {
  test('Tailwind outside stroke emits standalone outline class and SCSS respects rem unit + 2x scale', () => {
    const editor = makeEditor('DevCode')
    const box = node('rectangle', 0, 0, 160, 80)
    box.name = 'DevBox'
    box.fills = [paint('#3b82f6')]
    const outside = stroke('#ef4444', 2)
    outside.align = 'outside'
    box.strokes = [outside]
    editor.change('add', d => {
      d.nodes[box.id] = box
      d.pages[0].children.push(box.id)
    })

    const tw = generateDevCode(editor.state.doc, {
      pageId: editor.state.page,
      nodeIds: [box.id],
      platform: 'tailwind',
      unit: 'px',
      unitScale: 1,
    })
    expect(tw).toContain('outline outline-[2px] outline-[#ef4444] outline-offset-0')

    const scss = generateDevCode(editor.state.doc, {
      pageId: editor.state.page,
      nodeIds: [box.id],
      platform: 'scss',
      unit: 'rem',
      unitScale: 2,
    })
    expect(scss).toContain('20rem')
    expect(scss).toContain('10rem')
    expect(scss).not.toContain('160px')
    expect(scss).not.toContain('80px')
  })

  test('DevInspector Copy as HTML from SwiftUI resets unit to px, preserves copied notice, and renders no duplicate Generate HTML button', async () => {
    const writeText = vi.fn(async () => {})
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } })

    const editor = makeEditor('DevCopyHtml')
    const box = node('rectangle', 0, 0, 160, 80)
    box.name = 'DevBox'
    box.fills = [paint('#3b82f6')]
    editor.change('add', d => {
      d.nodes[box.id] = box
      d.pages[0].children.push(box.id)
    })
    editor.select([box.id])

    await act(async () => {
      root.render(<DevInspector editor={editor} document={editor.state.doc} page={editor.state.page} selection={editor.state.selection} locale="zh-CN" />)
    })

    // Switch to SwiftUI -> unit becomes pt
    const langTrigger = document.querySelector<HTMLButtonElement>('[data-testid="dev-code-lang"]')!
    await act(async () => { langTrigger.click() })
    const swiftOption = [...document.querySelectorAll<HTMLButtonElement>('[role="option"]')].find(el => el.textContent?.includes('SwiftUI'))!
    await act(async () => { swiftOption.click() })
    expect(document.querySelector('[data-testid="dev-code-unit"]')?.textContent).toContain('pt')

    // Click Copy as HTML (wait for dynamic import('./html-handoff') + clipboard write)
    await import('./html-handoff')
    const copyHtmlBtn = [...document.querySelectorAll<HTMLButtonElement>('button')].find(el => el.textContent?.trim() === '复制为 HTML')!
    await act(async () => {
      copyHtmlBtn.click()
      await vi.waitFor(() => {
        expect(writeText).toHaveBeenCalledTimes(1)
      })
      await Promise.resolve()
    })

    expect(document.querySelector('[data-testid="dev-code-unit"]')?.textContent).toContain('px')
    expect(document.body.textContent).toContain('已复制 HTML + CSS')
    const genHtmlButtons = [...document.querySelectorAll<HTMLButtonElement>('button')].filter(el => el.textContent?.trim() === '生成 HTML')
    expect(genHtmlButtons).toHaveLength(1)
  })
})
