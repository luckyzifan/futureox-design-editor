// @vitest-environment jsdom
// Focused regression tests for GitHub issues #8119 (Figma 126 & Sketch 2026
// Multi-Selection Inspector Parity) and #8122 (Figma 126 & Sketch 2026 ⌘K
// Command Bar & Quick Actions Parity).
// jsdom DOM/CSS contracts only: no Electron window or real-GPU render claim.
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { act, useSyncExternalStore, type ReactElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, test } from 'vitest'
import { CommandSearch } from './CommandSearch'
import { commandSearchEntries, filterCommandSearch } from './command-search'
import { recordCommandSearchUse, resetCommandSearchRecent } from './command-recent'
import { closeCommandSearch, requestCommandSearch } from './command-search-session'
import { Editor } from './engine'
import { interfacePreference } from './interface-preference'
import { blank, defaultLayout, defaultSizing, node, paint, type DesignDocument } from './model'
import { MultiSelectionInspector } from './MultiSelectionInspector'
import { PendingEditContext } from './pending-edit-context'
import { shortcutPreference } from './shortcut-preference'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const dir = path.dirname(fileURLToPath(import.meta.url))
let root: Root | undefined
let host: HTMLDivElement | undefined
const editors: Editor[] = []

function makeEditor(doc: DesignDocument) {
  const ed = new Editor(doc)
  editors.push(ed)
  return ed
}

async function render(element: ReactElement) {
  if (!host) {
    host = document.createElement('div')
    document.body.append(host)
  }
  if (!root) root = createRoot(host)
  await act(async () => { root?.render(element) })
  return host
}

function MultiInspectorHarness({ target, ids }: { target: Editor; ids: string[] }) {
  const { doc } = useSyncExternalStore(target.subscribe, target.panelSnapshot)
  const nodes = ids.map(id => doc.nodes[id]).filter(Boolean)
  return (
    <PendingEditContext.Provider value={target}>
      <MultiSelectionInspector editor={target} nodes={nodes} />
    </PendingEditContext.Provider>
  )
}

function setInput(input: HTMLInputElement, value: string) {
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.call(input, value)
  input.dispatchEvent(new Event('input', { bubbles: true }))
}

function plainFrameWithTwoRects(diagonal = false) {
  const doc = blank('MultiParity')
  const frame = node('frame', 0, 0, 480, 360)
  const a = node('rectangle', 20, 20, 80, 60)
  const b = node('rectangle', diagonal ? 180 : 140, diagonal ? 150 : 20, 80, 60)
  a.fills = [paint('#ff3366')]
  b.fills = [paint('#3366ff')]
  frame.children = [a.id, b.id]
  doc.nodes = { [frame.id]: frame, [a.id]: a, [b.id]: b }
  doc.pages[0].children = [frame.id]
  return { doc, frame, a, b }
}

beforeEach(() => {
  Element.prototype.scrollTo = () => {}
  if (typeof globalThis.ResizeObserver !== 'function') {
    globalThis.ResizeObserver = class { observe() {} unobserve() {} disconnect() {} } as typeof ResizeObserver
  }
  localStorage.clear()
  interfacePreference.reset()
  shortcutPreference.set('figma-like')
  closeCommandSearch()
  resetCommandSearchRecent()
  document.body.replaceChildren()
})

afterEach(async () => {
  await act(async () => { closeCommandSearch() })
  if (root) await act(async () => root?.unmount())
  root = undefined
  host?.remove()
  host = undefined
  for (const ed of editors.splice(0)) ed.dispose()
  resetCommandSearchRecent()
  interfacePreference.reset()
  shortcutPreference.set('figma-like')
  localStorage.clear()
  document.body.replaceChildren()
})

describe('#8119 Multi-Selection Inspector Parity (Figma 126 & Sketch 2026)', () => {
  test('AC1: hides W/H sizing modes and Min/Max on plain non-auto-layout rectangles, and shows them on-demand for flow, self auto-layout, or custom min/max bounds', async () => {
    for (const uiMode of ['figma', 'sketch'] as const) {
      await act(async () => { interfacePreference.set({ uiMode, locale: 'zh-CN' }) })
      const { doc, frame, a, b } = plainFrameWithTwoRects()
      const ed = makeEditor(doc)
      ed.select([a.id, b.id])
      const view = await render(<MultiInspectorHarness target={ed} ids={[a.id, b.id]} />)

      // Plain non-auto-layout rectangles must NOT leak sizing modes or min/max bounds.
      expect(view.querySelector('.figma-sizing-modes'), `${uiMode} plain sizing modes`).toBeNull()
      expect(view.querySelector('.figma-minmax-disclosure'), `${uiMode} plain min/max`).toBeNull()
      if (uiMode === 'sketch') {
        expect(view.querySelector('[data-property-section="layout"]')).toBeNull()
      }

      // Case A: parent enters Auto Layout / Stack flow -> sizing modes & min/max appear.
      await act(async () => {
        ed.updateProperties([frame.id], target => {
          target.layout = { ...defaultLayout(), mode: 'horizontal', gap: 12 }
        }, 'enable flow')
      })
      expect(view.querySelector('.figma-sizing-modes'), `${uiMode} flow sizing modes`).not.toBeNull()
      expect(view.querySelector('.figma-minmax-disclosure'), `${uiMode} flow min/max`).not.toBeNull()

      // Return parent to free layout -> controls hide again.
      await act(async () => {
        ed.updateProperties([frame.id], target => { target.layout = undefined }, 'disable flow')
      })
      expect(view.querySelector('.figma-sizing-modes')).toBeNull()
      expect(view.querySelector('.figma-minmax-disclosure')).toBeNull()

      // Case B: existing non-default min/max constraint -> controls appear and disclosure opens.
      await act(async () => {
        ed.updateProperties([a.id], target => {
          target.sizing = { ...defaultSizing(), minWidth: 48 }
        }, 'custom minWidth')
      })
      expect(view.querySelector('.figma-sizing-modes')).not.toBeNull()
      const bounds = view.querySelector<HTMLDetailsElement>('.figma-minmax-disclosure')
      expect(bounds).not.toBeNull()
      expect(bounds?.open).toBe(true)

      // Case C: selected containers with self Auto Layout / Stack -> controls appear.
      const autoDoc = blank('SelfAuto')
      const f1 = node('frame', 0, 0, 120, 80)
      const f2 = node('frame', 160, 0, 120, 80)
      f1.layout = { ...defaultLayout(), mode: 'vertical', gap: 8 }
      f2.layout = { ...defaultLayout(), mode: 'vertical', gap: 8 }
      autoDoc.nodes = { [f1.id]: f1, [f2.id]: f2 }
      autoDoc.pages[0].children = [f1.id, f2.id]
      const autoEd = makeEditor(autoDoc)
      autoEd.select([f1.id, f2.id])
      await render(<MultiInspectorHarness target={autoEd} ids={[f1.id, f2.id]} />)
      expect(view.querySelector('.figma-sizing-modes')).not.toBeNull()
      expect(view.querySelector('.figma-minmax-disclosure')).not.toBeNull()
    }
  })

  test('AC2: Figma places Constraints inside Position, mounts Fill/Stroke/Effects above Selection colors, and hides 0% corner smoothing by default', async () => {
    interfacePreference.set({ uiMode: 'figma', locale: 'zh-CN' })
    const { doc, a, b } = plainFrameWithTwoRects()
    const ed = makeEditor(doc)
    ed.select([a.id, b.id])
    const view = await render(<MultiInspectorHarness target={ed} ids={[a.id, b.id]} />)

    // Constraints live in Position, not Layout.
    const position = view.querySelector<HTMLElement>('[data-property-section="position"]')
    const layout = view.querySelector<HTMLElement>('[data-property-section="layout"]')
    expect(position?.querySelector('.figma-constraints-disclosure')).not.toBeNull()
    expect(position?.querySelector('.constraint-box')).not.toBeNull()
    expect(layout?.querySelector('.figma-constraints-disclosure')).toBeNull()
    expect(layout?.querySelector('.figma-sizing-modes')).toBeNull()
    expect(layout?.querySelector('.figma-minmax-disclosure')).toBeNull()

    // MultiStylePanel (Fill / Stroke / Effects) strictly precedes Selection colors in DOM order.
    const fills = view.querySelector<HTMLElement>('section[aria-label="多选填充"]')
    const strokes = view.querySelector<HTMLElement>('section[aria-label="多选描边"]')
    const effects = view.querySelector<HTMLElement>('section[aria-label="多选效果"]')
    const selectionColors = view.querySelector<HTMLElement>('section[aria-label="选区颜色"]')
    expect(fills).not.toBeNull()
    expect(strokes).not.toBeNull()
    expect(effects).not.toBeNull()
    expect(selectionColors).not.toBeNull()
    expect(Boolean(fills && selectionColors && (fills.compareDocumentPosition(selectionColors) & Node.DOCUMENT_POSITION_FOLLOWING))).toBe(true)
    expect(Boolean(effects && selectionColors && (effects.compareDocumentPosition(selectionColors) & Node.DOCUMENT_POSITION_FOLLOWING))).toBe(true)

    // 0% corner smoothing is not persistently mounted until independent corners or smoothing > 0.
    expect(view.querySelector('[data-testid="multi-corner-smoothing"]')).toBeNull()
    const indToggle = view.querySelector<HTMLButtonElement>('[data-testid="multi-independent-corners-toggle"]')
    await act(async () => { indToggle?.click() })
    expect(view.querySelector('[data-testid="multi-corner-smoothing"]')).not.toBeNull()
    await act(async () => { indToggle?.click() })
    expect(view.querySelector('[data-testid="multi-corner-smoothing"]')).toBeNull()
    await act(async () => {
      ed.updateProperties([a.id], target => { target.smoothing = 0.6 }, 'set smoothing')
    })
    const smoothDetails = view.querySelector<HTMLDetailsElement>('[data-testid="multi-corner-smoothing"]')
    expect(smoothDetails).not.toBeNull()
    expect(smoothDetails?.open).toBe(true)
  })

  test('AC3: Sketch shows same-kind title, removes Figma headings and Selection colors, keeps Style/Corners/Pinning hierarchy and spacing/tidy controls', async () => {
    interfacePreference.set({ uiMode: 'sketch', locale: 'zh-CN' })
    const { doc, frame, a, b } = plainFrameWithTwoRects(true)
    const ed = makeEditor(doc)
    ed.select([a.id, b.id])
    const view = await render(<MultiInspectorHarness target={ed} ids={[a.id, b.id]} />)

    // Same-kind multi-select header shows specific layer kind (矩形 / Rectangle), not generic count.
    expect(view.querySelector('.panel-tabs > span')?.textContent).toBe('矩形')
    await act(async () => { interfacePreference.set({ uiMode: 'sketch', locale: 'en' }) })
    expect(view.querySelector('.panel-tabs > span')?.textContent).toBe('Rectangle')
    await act(async () => { interfacePreference.set({ uiMode: 'sketch', locale: 'zh-CN' }) })

    // Pin anchor box lives in Position without Figma's "父画板尺寸约束" heading.
    const position = view.querySelector<HTMLElement>('[data-property-section="position"]')
    expect(position?.querySelector('.constraint-box.sketch-constraint-box')).not.toBeNull()
    expect(view.textContent).not.toContain('父画板尺寸约束')

    // Style section uses Sketch "样式" heading + Layer style picker + "角" heading (never "外观").
    const styleSection = view.querySelector<HTMLElement>('[data-property-section="appearance"]')
    expect(styleSection?.querySelector('h3')?.textContent).toBe('样式')
    expect(styleSection?.querySelector('[data-testid="multi-sketch-layer-style"]')).not.toBeNull()
    expect(styleSection?.querySelector('h4')?.textContent).toBe('角')
    expect(view.querySelector('[data-testid="multi-corner-smoothing"]')).toBeNull()

    // Corner smoothing stays accessible on-demand via Sketch corner settings button.
    const cornerSettings = view.querySelector<HTMLButtonElement>('[data-testid="multi-sketch-corner-settings"]')
    await act(async () => { cornerSettings?.click() })
    expect(view.querySelector('[data-testid="multi-corner-smoothing"]')).not.toBeNull()

    // Sketch multi-selection omits Figma-style Selection colors panel completely.
    expect(view.querySelector('section[aria-label="选区颜色"]')).toBeNull()
    expect(view.querySelector('section[aria-label="Selection colors"]')).toBeNull()

    // Top alignment bar keeps horizontal/vertical spacing & Tidy available even for 2 diagonal rects.
    const alignmentBar = view.querySelector<HTMLElement>('.sketch-inspector-alignment')
    expect(alignmentBar).not.toBeNull()
    const hGap = alignmentBar?.querySelector<HTMLInputElement>('input[aria-label="水平间距"]')
    const vGap = alignmentBar?.querySelector<HTMLInputElement>('input[aria-label="垂直间距"]')
    const tidy = alignmentBar?.querySelector<HTMLButtonElement>('button[aria-label="整理"]')
    expect(hGap).not.toBeNull()
    expect(vGap).not.toBeNull()
    expect(tidy).not.toBeNull()
    expect(hGap?.value).toBe('80')
    expect(vGap?.value).toBe('70')

    // Editing spacing updates position atomically and undoes in one step.
    const before = ed.authoredDocument
    await act(async () => {
      if (!hGap) return
      hGap.focus()
      setInput(hGap, '24')
      hGap.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }))
    })
    expect(ed.state.doc.nodes[b.id].transform[4]).toBe(124)
    await act(async () => { ed.undo() })
    expect(ed.authoredDocument).toEqual(before)

    // Heterogeneous selection falls back to layer count.
    const ellipse = node('ellipse', 260, 20, 60, 60)
    await act(async () => {
      ed.change('add ellipse', draft => {
        draft.nodes[ellipse.id] = ellipse
        draft.nodes[frame.id].children.push(ellipse.id)
      })
      ed.select([a.id, ellipse.id])
    })
    await render(<MultiInspectorHarness target={ed} ids={[a.id, ellipse.id]} />)
    expect(view.querySelector('.panel-tabs > span')?.textContent).toBe('2 个图层')
  })
})

describe('#8122 ⌘K Command Bar & Quick Actions Parity (Figma 126 & Sketch 2026)', () => {
  test('AC1: Figma ⌘K removes header, places Search input above tabs, floats above bottom dock, and prioritizes Recents + edit commands over AI on empty query', async () => {
    interfacePreference.set({ uiMode: 'figma', locale: 'zh-CN' })
    shortcutPreference.set('figma-like')
    const { doc, a, b } = plainFrameWithTwoRects()
    const ed = makeEditor(doc)
    ed.select([a.id, b.id])

    const canvas = document.createElement('div')
    canvas.tabIndex = 0
    document.body.append(canvas)
    await render(<CommandSearch editor={ed} />)
    await act(async () => { requestCommandSearch(canvas) })

    const dialog = document.querySelector<HTMLElement>('.command-search-dialog')
    const input = dialog?.querySelector<HTMLInputElement>('input[role="combobox"]')
    const tabs = dialog?.querySelector<HTMLElement>('.command-search-tabs')
    expect(dialog).not.toBeNull()
    expect(dialog?.querySelector('header')).toBeNull()
    expect(dialog?.querySelector('h2')).toBeNull()
    expect(dialog?.getAttribute('aria-label')).toBe('快速操作')
    expect(input).not.toBeNull()
    expect(tabs).not.toBeNull()
    // Search input MUST strictly precede tabs in DOM order.
    expect(Boolean(input && tabs && (input.compareDocumentPosition(tabs) & Node.DOCUMENT_POSITION_FOLLOWING))).toBe(true)

    // Empty query must NOT be hijacked by AI commands; high-frequency edit/layout/group commands lead.
    const initialOptions = [...document.querySelectorAll<HTMLButtonElement>('.command-search-option')]
    expect(initialOptions.length).toBeGreaterThan(5)
    const topFiveGroups = initialOptions.slice(0, 5).map(el => el.dataset.commandGroup)
    expect(topFiveGroups.every(group => group !== 'ai')).toBe(true)
    const topEightIds = initialOptions.slice(0, 8).map(el => el.dataset.command)
    expect(topEightIds).toEqual(expect.arrayContaining(['auto-layout', 'group', 'create-component']))

    // Typing "ai" surfaces AI entries at the top under the AI section heading.
    await act(async () => {
      if (input) setInput(input, 'ai')
    })
    const aiOptions = [...document.querySelectorAll<HTMLButtonElement>('.command-search-option')]
    expect(aiOptions.length).toBeGreaterThan(3)
    expect(aiOptions.slice(0, 4).every(el => el.dataset.commandGroup === 'ai')).toBe(true)
    expect(document.querySelector('[data-command-section="ai"]')?.textContent).toBe('AI 动作')

    // Recording a recent command elevates it to index 0 under Recents on empty query.
    recordCommandSearchUse('rename')
    await act(async () => {
      if (input) setInput(input, '')
    })
    const withRecents = [...document.querySelectorAll<HTMLButtonElement>('.command-search-option')]
    expect(withRecents[0]?.dataset.command).toBe('rename')
    expect(document.querySelector('[data-command-section="recents"]')?.textContent).toBe('最近使用')

    // CSS positions Figma Quick Actions docked above the bottom toolbar.
    const css = fs.readFileSync(path.join(dir, 'command-search.css'), 'utf8')
    expect(css).toMatch(/\.command-search-backdrop\s*\{[^}]*align-items:\s*flex-end/)
  })

  test('AC2: Sketch ⌘K removes Run header for a single-line Spotlight bar and leads empty query with insert/asset/style commands instead of clipboard wall', async () => {
    interfacePreference.set({ uiMode: 'sketch', locale: 'zh-CN' })
    shortcutPreference.set('sketch-like')
    const { doc, a, b } = plainFrameWithTwoRects()
    const ed = makeEditor(doc)
    ed.select([a.id, b.id])

    const canvas = document.createElement('div')
    canvas.tabIndex = 0
    document.body.append(canvas)
    await render(<CommandSearch editor={ed} />)
    await act(async () => { requestCommandSearch(canvas) })

    const dialog = document.querySelector<HTMLElement>('.command-search-dialog')
    const input = dialog?.querySelector<HTMLInputElement>('input[role="combobox"]')
    expect(dialog).not.toBeNull()
    expect(dialog?.querySelector('header')).toBeNull()
    expect(dialog?.querySelector('h2')).toBeNull()
    expect(dialog?.getAttribute('aria-label')).toBe('运行…')
    expect(dialog?.querySelector('.command-search-bar')).not.toBeNull()
    expect(dialog?.querySelector('.command-search-filter')).not.toBeNull()
    expect(dialog?.querySelector('button[aria-label="关闭命令搜索"]')).not.toBeNull()
    expect(input).not.toBeNull()

    // Empty query must NOT lead with clipboard commands (copy/cut/paste wall).
    const initialOptions = [...document.querySelectorAll<HTMLButtonElement>('.command-search-option')]
    const topEightIds = initialOptions.slice(0, 8).map(el => el.dataset.command)
    const clipboardIds = new Set(['copy', 'cut', 'paste', 'paste-here', 'paste-in-place', 'paste-to-replace', 'paste-over-selection'])
    expect(topEightIds.some(id => id !== undefined && clipboardIds.has(id))).toBe(false)
    expect(topEightIds).toEqual(expect.arrayContaining([
      'sketch-show-assets',
      'sketch-insert-text-style',
      'sketch-insert-layer-style',
      'panel-variables',
      'sketch-insert-frame-template',
      'sketch-insert-graphic-template',
      'sketch-replace-layer-style',
    ]))

    // Empty-selection Sketch command search also leads with insert/style/template actions.
    await act(async () => { ed.select([]) })
    const sketchCtx = { profile: 'sketch-like' as const, platform: 'mac' as const, desktop: true, uiMode: 'sketch' as const }
    const emptySelRanked = filterCommandSearch(commandSearchEntries(ed, sketchCtx, 'zh-CN'), '')
    expect(emptySelRanked.slice(0, 6).some(entry => clipboardIds.has(entry.id))).toBe(false)
    expect(emptySelRanked.slice(0, 8).map(entry => entry.id)).toEqual(expect.arrayContaining([
      'sketch-show-assets',
      'sketch-insert-text-style',
      'sketch-insert-layer-style',
      'panel-variables',
      'sketch-insert-frame-template',
      'sketch-insert-graphic-template',
    ]))

    // Recent usage takes precedence over default Sketch ordering.
    recordCommandSearchUse('sketch-find-color')
    const afterRecent = filterCommandSearch(commandSearchEntries(ed, sketchCtx, 'zh-CN'), '')
    expect(afterRecent[0]?.id).toBe('sketch-find-color')

    // Esc closes dialog cleanly and returns focus to canvas.
    await act(async () => {
      input?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))
    })
    expect(document.querySelector('.command-search-dialog')).toBeNull()
  })
})
