// @vitest-environment jsdom
// Targeted React/jsdom + WASM Editor regression suite for GitHub issues:
// - #8164: Figma 126 Version History right-dock timeline & single-version checkbox split
// - #8165: Figma 126 compact floating Export card (Shift+Cmd+E)
// - #8166: Dual-layout Batch Rename dialog (Cmd+R) parity
// - #8167: Sketch 2026 Grid/Layout Settings sheet & 3-tab icon Document Settings parity
// Honest scope: jsdom DOM/CSS + real Editor/WASM model contracts; no Electron GPU window.
import { readFileSync } from 'node:fs'
import { URL as FileURL } from 'node:url'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { defaultColorSettings } from './color'
import { Editor } from './engine'
import { ExportOwner } from './export-ownership'
import { interfacePreference } from './interface-preference'
import { blank, node, paint, validateDocument } from './model'
import { closeBatchRename, requestBatchRename } from './batch-rename-session'
import {
  requestSketchGridDialog,
  resetSketchGridDefaults,
  sketchGridDefaults,
  sketchGridFor,
  sketchGridMap,
} from './sketch-canvas-grids'

const historyMock = vi.hoisted(() => ({ api: null as any }))
vi.mock('./document-history', () => ({ createDocumentHistory: () => historyMock.api }))
vi.mock('./kernel/Surface', () => ({
  KernelSurface: () => <div data-testid="mock-kernel-surface" />,
}))

import { BatchRenameDialog } from './BatchRenameDialog'
import { ColorPanel } from './ColorPanel'
import { DocumentHistoryDialog } from './DocumentHistoryDialog'
import { ExportPanel } from './ExportPanel'
import { SketchGridSettingsDialog } from './SketchGridSettingsDialog'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let root: Root
let host: HTMLDivElement
const editors: Editor[] = []

function makeEditor(doc = blank('Parity 8164-8167')) {
  const ed = new Editor(doc)
  editors.push(ed)
  return ed
}

async function flush(times = 4) {
  for (let i = 0; i < times; i += 1) await Promise.resolve()
}

async function setInput(input: HTMLInputElement, value: string) {
  await act(async () => {
    input.focus()
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set
    setter?.call(input, value)
    input.dispatchEvent(new Event('input', { bubbles: true }))
    input.dispatchEvent(new Event('change', { bubbles: true }))
  })
}

beforeEach(() => {
  localStorage.clear()
  interfacePreference.reset()
  resetSketchGridDefaults()
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
})

afterEach(async () => {
  await act(async () => root.unmount())
  for (const ed of editors.splice(0)) {
    closeBatchRename(ed)
    ed.dispose()
  }
  host.remove()
  document.body.replaceChildren()
  interfacePreference.reset()
  resetSketchGridDefaults()
  localStorage.clear()
  vi.restoreAllMocks()
})

describe('#8164 Figma 126 Version History right-dock timeline & checkbox split fix', () => {
  test('Figma mode docks non-modally on the right without inert backdrop, fixes single-version checkbox split, and tucks row actions into secondary menu', async () => {
    interfacePreference.set({ uiMode: 'figma', locale: 'zh-CN' })
    const doc = blank('Version Dock Doc')
    historyMock.api = {
      route: 'desktop',
      list: vi.fn(async (_id: string, _before?: number, milestonesOnly?: boolean) => ({
        entries: milestonesOnly
          ? []
          : [{ revision: 1, createdAt: Date.UTC(2026, 11, 27, 5, 0, 0), summary: '自动保存' }],
        hasMore: false,
      })),
      load: vi.fn(async () => ({ document: doc, revision: 1 })),
      restore: vi.fn(async () => ({ restored: true, document: doc, revision: 2, adopted: true })),
      createMilestone: vi.fn(async () => ({ revision: 2, updatedAt: Date.now() })),
      labelRevision: vi.fn(async () => undefined),
      duplicateRevision: vi.fn(async () => ({ document: doc, revision: 1, updatedAt: Date.now() })),
    }

    const canvasSibling = document.createElement('div')
    canvasSibling.dataset.testid = 'canvas'
    document.body.append(canvasSibling)
    const onClose = vi.fn()

    await act(async () => {
      root.render(
        <DocumentHistoryDialog
          documentId={doc.id}
          documentName={doc.name}
          currentDocument={doc}
          unsaved={false}
          onLocalAdopt={() => true}
          onClose={onClose}
        />,
      )
      await flush()
    })

    // 1. Non-modal right-dock panel: no full-screen modal backdrop and canvas stays non-inert.
    expect(host.querySelector('.modal-backdrop')).toBeNull()
    const dock = host.querySelector<HTMLElement>('section[role="dialog"][data-history-dock="figma"]')
    expect(dock).not.toBeNull()
    expect(dock?.getAttribute('aria-modal')).toBe('false')
    expect(canvasSibling.hasAttribute('inert')).toBe(false)

    // 2. Compact Figma header controls (filter + create + refresh + close) & shortcut hint.
    expect(dock?.querySelector('[data-testid="history-dock-filter-btn"]')).not.toBeNull()
    expect(dock?.querySelector('[data-testid="history-dock-create-btn"]')).not.toBeNull()
    expect(dock?.querySelector('[data-testid="history-dock-refresh-btn"]')).not.toBeNull()
    expect(dock?.querySelector('.history-dock-hint')?.textContent).toContain('⌘ + ⌥ + S')

    // 3. Single-version checkbox NEVER hits .dialog-row > label:only-child justify-content: space-between.
    const checkbox = dock?.querySelector<HTMLInputElement>('input[type="checkbox"]')
    expect(checkbox).not.toBeNull()
    const label = checkbox?.closest('label')
    expect(label?.classList.contains('sketch-check-row')).toBe(true)
    expect(label?.style.justifyContent).toBe('flex-start')
    expect(label?.style.width).toBe('auto')
    expect(label?.parentElement?.classList.contains('dialog-row')).toBe(false)

    // CSS rule itself also guards checkbox labels against space-between tearing.
    const modalCss = readFileSync(new FileURL('./modal-system.css', import.meta.url), 'utf8')
    expect(modalCss).not.toMatch(/\.dialog-row > label:only-child\s*\{/)
    expect(modalCss).toContain('.dialog-row > label:only-child:not(.sketch-check-row):not(:has(> input[type="checkbox"]))')

    // 4. Single-version row uses compact secondary action menu (<details>) instead of 5 exposed buttons.
    const entry = dock?.querySelector<HTMLElement>('.history-timeline-entry')
    expect(entry).not.toBeNull()
    const moreDetails = entry?.querySelector<HTMLDetailsElement>('details.history-entry-more')
    expect(moreDetails).not.toBeNull()
    expect(moreDetails?.open).toBe(false)

    // 5. Top-bar filter button toggles milestonesOnly cleanly and Escape closes dock.
    const filterBtn = dock!.querySelector<HTMLButtonElement>('[data-testid="history-dock-filter-btn"]')!
    await act(async () => { filterBtn.click(); await flush() })
    expect(filterBtn.getAttribute('aria-pressed')).toBe('true')
    expect(checkbox?.checked).toBe(true)

    await act(async () => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))
    })
    expect(onClose).toHaveBeenCalledTimes(1)
  })

  test('Sketch negative control keeps centered modal while also fixing single-version checkbox tear', async () => {
    interfacePreference.set({ uiMode: 'sketch', locale: 'zh-CN' })
    const doc = blank('Sketch History Doc')
    historyMock.api = {
      route: 'desktop',
      list: vi.fn(async () => ({
        entries: [{ revision: 1, createdAt: Date.UTC(2026, 11, 27, 5, 0, 0), summary: '自动保存' }],
        hasMore: false,
      })),
      load: vi.fn(async () => ({ document: doc, revision: 1 })),
      restore: vi.fn(async () => null),
    }

    await act(async () => {
      root.render(
        <DocumentHistoryDialog
          documentId={doc.id}
          documentName={doc.name}
          currentDocument={doc}
          unsaved={false}
          onLocalAdopt={() => true}
          onClose={() => {}}
        />,
      )
      await flush()
    })

    const dialog = host.querySelector<HTMLElement>('section[role="dialog"]')
    expect(dialog?.getAttribute('aria-modal')).toBe('true')
    expect(host.querySelector('.modal-backdrop')).not.toBeNull()
    const label = dialog?.querySelector<HTMLInputElement>('input[type="checkbox"]')?.closest('label')
    expect(label?.classList.contains('sketch-check-row')).toBe(true)
    expect(label?.style.justifyContent).toBe('flex-start')
    expect(label?.style.width).toBe('auto')
  })
})

describe('#8165 Figma 126 compact floating Export card (Shift+Cmd+E)', () => {
  test('Figma Shift+Cmd+E opens compact non-modal floating Export card with clean empty state and zero segmented tab walls', async () => {
    await import('./AllAssetsExport')
    interfacePreference.set({ uiMode: 'figma', locale: 'zh-CN' })
    const doc = blank('Compact Export Empty')
    const rect = node('rectangle', 0, 0, 80, 60)
    doc.nodes[rect.id] = rect
    doc.pages[0].children = [rect.id]
    const editor = makeEditor(doc)
    editor.select([rect.id])

    await act(async () => {
      root.render(<ExportPanel editor={editor} initialTarget="assets" onOpenFramesPdf={() => {}} onClose={() => {}} />)
      await flush()
    })
    await vi.waitFor(() => expect(host.querySelector('[data-testid="figma-export-floating-card"]')).not.toBeNull())

    // No full-screen backdrop, non-modal floating card, clean title "导出", zero segmented bars, no PDF button.
    expect(host.querySelector('.feature-backdrop')).toBeNull()
    const dialog = host.querySelector<HTMLElement>('[role="dialog"]')
    expect(dialog?.getAttribute('aria-modal')).toBe('false')
    expect(dialog?.getAttribute('aria-label')).toBe('导出')
    expect(dialog?.querySelector('header strong')?.textContent).toBe('导出')
    expect(dialog?.querySelectorAll('.dialog-segmented')).toHaveLength(0)
    expect(dialog?.textContent).not.toContain('将画框导出为 PDF…')
    expect(dialog?.textContent).not.toContain('全部格式')
    expect(dialog?.textContent).not.toContain('勾选所列')
    expect(dialog?.textContent).not.toContain('输出编码')

    // Compact control bar + clean empty guidance.
    expect(dialog?.textContent).toContain('已选 0 / 0')
    const exportBtn = dialog?.querySelector<HTMLButtonElement>('[data-testid="figma-export-primary-btn"]')
    expect(exportBtn?.textContent).toBe('导出')
    expect(exportBtn?.disabled).toBe(true)
    expect(dialog?.querySelector('[data-testid="figma-export-empty-state"]')).not.toBeNull()

    // English copy matches native Figma 126 wording.
    await act(async () => { interfacePreference.set({ locale: 'en' }) })
    expect(dialog?.querySelector('header strong')?.textContent).toBe('Export')
    expect(dialog?.textContent).toContain('0 of 0 selected')
    expect(exportBtn?.textContent).toBe('Export')
    expect(dialog?.textContent).toContain('No selected layers have export settings.')
  })

  test('Figma compact floating card surfaces fail-closed output encoding for HDR/wide-gamut layers and keeps regular Export modal intact', async () => {
    await import('./AllAssetsExport')
    interfacePreference.set({ uiMode: 'figma', locale: 'zh-CN' })
    const doc = blank('Compact Export P3')
    doc.schemaVersion = 10
    doc.colorManagement = { ...defaultColorSettings(), documentSpace: 'display-p3', compositingSpace: 'display-p3' }
    const rect = node('rectangle', 0, 0, 80, 60)
    rect.name = 'WideCard'
    rect.fills = [paint('color(display-p3 1 0 0)')]
    rect.exportSettings = [{ id: 'p3-1x', format: 'png', scale: 1, suffix: '' }]
    doc.nodes[rect.id] = rect
    doc.pages[0].children = [rect.id]
    const editor = makeEditor(doc)

    await act(async () => {
      root.render(<ExportPanel editor={editor} initialTarget="assets" onClose={() => {}} />)
      await flush()
    })
    await vi.waitFor(() => expect(host.querySelector('[data-testid="figma-export-primary-btn"]')).not.toBeNull())

    // Fail-closed: Export stays disabled until explicit output encoding is chosen, and advanced options stay collapsed.
    const exportBtn = host.querySelector<HTMLButtonElement>('[data-testid="figma-export-primary-btn"]')!
    expect(exportBtn.disabled).toBe(true)
    expect(host.querySelector<HTMLButtonElement>('button[aria-label="全部资产输出编码"]')).not.toBeNull()
    const details = host.querySelector<HTMLDetailsElement>('[data-testid="figma-export-advanced-options"]')!
    expect(details.open).toBe(false)

    // Negative control: regular ExportPanel (without initialTarget="assets") stays full image export modal.
    await act(async () => {
      root.render(<ExportPanel key="full" editor={editor} onClose={() => {}} />)
      await flush()
    })
    expect(host.querySelector('.feature-backdrop')).not.toBeNull()
    expect(host.querySelector('[role="dialog"]')?.getAttribute('aria-modal')).toBe('true')
    expect(host.querySelector('[role="dialog"]')?.getAttribute('aria-label')).toBe('导出图像')
  })
})

describe('#8166 Dual-layout Batch Rename dialog (Cmd+R) parity', () => {
  function makeRenameEditor() {
    const doc = blank('Rename 8166')
    const a = node('rectangle', 0, 0, 100, 40); a.name = 'Card Alpha'
    const b = node('rectangle', 0, 60, 100, 40); b.name = 'Card Beta'
    const c = node('rectangle', 0, 120, 100, 40); c.name = 'Flag'
    doc.nodes = { [a.id]: a, [b.id]: b, [c.id]: c }
    doc.pages[0].children = [a.id, b.id, c.id]
    const editor = makeEditor(doc)
    editor.select([a.id, b.id, c.id])
    return { editor, a, b, c }
  }

  test('Figma mode uses compact 2-column split with 2 text inputs, 0 checkboxes, 3 tokens, always-visible Start number, and Match->Rename to replacement', async () => {
    interfacePreference.set({ uiMode: 'figma', locale: 'zh-CN' })
    const { editor, a, b, c } = makeRenameEditor()

    await act(async () => root.render(<BatchRenameDialog editor={editor} />))
    await act(async () => { requestBatchRename(editor, 'selection') })

    const dialog = document.querySelector<HTMLElement>('.batch-rename-dialog')!
    expect(dialog.getAttribute('data-ui-mode')).toBe('figma')
    expect(dialog.querySelector('[data-testid="batch-rename-figma-split"]')).not.toBeNull()

    // Compact default controls: 2 text inputs (Match + Rename to), 0 checkboxes, 3 token buttons, always-visible inline start.
    const inlineStart = dialog.querySelector<HTMLElement>('[data-testid="batch-rename-inline-start"]')
    expect(inlineStart).not.toBeNull()
    const nonStartTextInputs = [...dialog.querySelectorAll<HTMLInputElement>('input')]
      .filter(el => el.type !== 'checkbox' && !inlineStart!.contains(el))
    expect(nonStartTextInputs).toHaveLength(2)
    expect(dialog.querySelectorAll('input[type="checkbox"]')).toHaveLength(0)
    expect([...dialog.querySelectorAll<HTMLButtonElement>('.batch-rename-tokens button')].map(btn => btn.textContent))
      .toEqual(['当前名称', '升序编号 ↑', '降序编号 ↓'])

    // Two-field native Figma semantics: Match="Card" + Rename to="Item-$nn" with Start=5 leaves Flag untouched.
    await setInput(nonStartTextInputs[0], 'Card')
    await setInput(nonStartTextInputs[1], 'Item-$nn')
    await setInput(inlineStart!.querySelector('input')!, '5')

    const rows = [...dialog.querySelectorAll('tbody tr td:nth-child(2)')].map(td => td.textContent)
    expect(rows).toEqual(['Flag', 'Item-06 Beta', 'Item-07 Alpha'])

    const submit = [...dialog.querySelectorAll<HTMLButtonElement>('footer button')].find(btn => btn.type === 'submit')!
    await act(async () => submit.click())
    expect(editor.state.doc.nodes[c.id].name).toBe('Flag')
    expect(editor.state.doc.nodes[b.id].name).toBe('Item-06 Beta')
    expect(editor.state.doc.nodes[a.id].name).toBe('Item-07 Alpha')
  })

  test('Sketch selection mode shows Filter + Match(gear) + Rename, 3 grouped token chips (not 10 buttons), and Before/After sort toggle', async () => {
    interfacePreference.set({ uiMode: 'sketch', locale: 'zh-CN' })
    const { editor, a, b, c } = makeRenameEditor()

    await act(async () => root.render(<BatchRenameDialog editor={editor} />))
    await act(async () => { requestBatchRename(editor, 'selection') })

    const dialog = document.querySelector<HTMLElement>('.batch-rename-dialog')!
    expect(dialog.getAttribute('data-ui-mode')).toBe('sketch')
    expect(dialog.querySelector('[data-testid="batch-rename-sketch-form"]')).not.toBeNull()

    // 3 compact rows including Filter even in selection scope.
    const rowInputs = [...dialog.querySelectorAll<HTMLInputElement>('.batch-rename-sketch-row input')]
    expect(rowInputs).toHaveLength(3)
    expect(dialog.querySelectorAll('.batch-rename-tokens button')).toHaveLength(3)
    expect([...dialog.querySelectorAll<HTMLButtonElement>('.batch-rename-tokens > .batch-rename-token-group > button')].map(btn => btn.textContent))
      .toEqual(['名称', '顺序', '尺寸'])

    // Gear button toggles Match case / Regex options.
    expect(dialog.querySelector('[data-testid="batch-rename-match-options"]')).toBeNull()
    await act(async () => dialog.querySelector<HTMLButtonElement>('[data-testid="batch-rename-match-options-toggle"]')!.click())
    expect(dialog.querySelector('[data-testid="batch-rename-match-options"]')).not.toBeNull()

    // Filter works in selection scope!
    await setInput(rowInputs[0], 'Card')
    expect([...dialog.querySelectorAll('tbody tr td:first-child')].map(td => td.textContent)).toEqual(['Card Beta', 'Card Alpha'])

    // Grouped token chip menu inserts Sketch token.
    await act(async () => {
      rowInputs[2].focus()
      dialog.querySelector<HTMLButtonElement>('[data-testid="batch-rename-chip-sequence"]')!.click()
    })
    const ascItem = [...dialog.querySelectorAll<HTMLButtonElement>('.batch-rename-token-menu [role="menuitem"]')]
      .find(btn => btn.firstElementChild?.textContent === '升序编号 ↑')!
    await act(async () => ascItem.click())
    expect(rowInputs[2].value).toBe('%n')

    // Preview table header shows Before (with sort toggle) | After and reverses sequence order.
    const ths = [...dialog.querySelectorAll('thead th')]
    expect(ths.map(th => th.textContent)).toEqual(['之前', '之后'])
    expect([...dialog.querySelectorAll('tbody tr td:nth-child(2)')].map(td => td.textContent)).toEqual(['1', '2'])
    await act(async () => dialog.querySelector<HTMLButtonElement>('[data-testid="batch-rename-reverse"]')!.click())
    expect([...dialog.querySelectorAll('tbody tr td:first-child')].map(td => td.textContent)).toEqual(['Card Alpha', 'Card Beta'])

    const submit = [...dialog.querySelectorAll<HTMLButtonElement>('footer button')].find(btn => btn.type === 'submit')!
    await act(async () => submit.click())
    expect(editor.state.doc.nodes[a.id].name).toBe('1')
    expect(editor.state.doc.nodes[b.id].name).toBe('2')
    expect(editor.state.doc.nodes[c.id].name).toBe('Flag')
  })
})

describe('#8167 Sketch 2026 Grid/Layout Settings sheet & 3-tab icon Document Settings', () => {
  test('Sketch Layout Settings renders Dark->Light colors, Gutter height before Row height multiplier, Save as default switch, and OK button', async () => {
    interfacePreference.set({ uiMode: 'sketch', locale: 'zh-CN' })
    const doc = blank('Grid 8167')
    const frame = node('frame', 0, 0, 960, 600)
    doc.nodes[frame.id] = frame
    doc.pages[0].children = [frame.id]
    const editor = makeEditor(doc)
    editor.select([frame.id])

    await act(async () => root.render(<SketchGridSettingsDialog available editor={editor} />))
    await act(async () => { expect(requestSketchGridDialog(editor, 'layout')).toBe(true) })

    const dialog = document.querySelector<HTMLElement>('[data-testid="sketch-layout-settings"]')!
    expect(dialog).not.toBeNull()

    // 1. Colors row: Dark first, Light second, never Light canvas / Dark canvas.
    const colorLabels = [...dialog.querySelectorAll<HTMLElement>('[data-testid="sketch-grid-colors"] [data-grid-color-role] > span')]
      .map(el => el.textContent)
    expect(colorLabels).toEqual(['暗', '亮'])
    expect(dialog.textContent).not.toContain('浅色画布')
    expect(dialog.textContent).not.toContain('深色画布')

    // 2. Rows section: 间距高度 (12px) BEFORE 行高 (5 × 间距高度).
    const rowsSection = dialog.querySelector<HTMLElement>('[data-testid="sketch-layout-rows-section"]')!
    const rowFieldInputs = [...rowsSection.querySelectorAll<HTMLInputElement>('input[name]')]
    expect(rowFieldInputs.map(el => el.name)).toEqual(['gutterHeight', 'rowHeight'])
    expect(rowsSection.textContent).toContain('间距高度')
    expect(rowsSection.querySelector('[data-testid="sketch-layout-row-multiplier-suffix"]')?.textContent).toBe('× 间距高度')
    expect(rowFieldInputs[0].value).toBe('12')
    expect(rowFieldInputs[1].value).toBe('5')

    // Editing multiplier 5 -> 4 with gutterHeight 12 yields 48px rowHeight; editing gutterHeight 12 -> 16 yields 64px (4 × 16).
    await setInput(rowFieldInputs[1], '4')
    await act(async () => { rowFieldInputs[1].blur() })
    await setInput(rowFieldInputs[0], '16')
    await act(async () => { rowFieldInputs[0].blur() })
    expect(rowFieldInputs[1].value).toBe('4')

    // 3. Footer: Save as default switch + Cancel / OK buttons (no "设为默认设置" or "应用" button).
    const footerSwitch = dialog.querySelector<HTMLInputElement>('[data-testid="sketch-grid-save-default"]')!
    expect(footerSwitch.getAttribute('role')).toBe('switch')
    expect(footerSwitch.closest('label')?.textContent).toContain('保存为默认设置')
    const footerButtons = [...dialog.querySelectorAll<HTMLButtonElement>('footer button')].map(b => b.textContent)
    expect(footerButtons).toEqual(['取消', '确认'])

    await act(async () => footerSwitch.click())
    await act(async () => dialog.querySelector<HTMLButtonElement>('footer button.primary')!.click())

    const stored = sketchGridFor(sketchGridMap(editor.state.doc), frame.id).layout
    expect(stored?.gutterHeight).toBe(16)
    expect(stored?.rowHeight).toBe(64)
    expect(sketchGridDefaults().layout.gutterHeight).toBe(16)
    expect(sketchGridDefaults().layout.rowHeight).toBe(64)
    expect(() => validateDocument(editor.state.doc)).not.toThrow()
  })

  test('Sketch Document Settings opens on General with 3 icon+label tabs (General | Embedded Fonts | Libraries) and excludes Color & HDR', async () => {
    interfacePreference.set({ uiMode: 'sketch', locale: 'zh-CN' })
    const editor = makeEditor(blank('Doc Settings 8167'))

    await act(async () => {
      root.render(<ColorPanel editor={editor} onClose={() => {}} exports={new ExportOwner()} initialTab="fonts" />)
      await flush()
    })

    const dialog = document.body.querySelector<HTMLElement>('[role="dialog"][data-sketch-doc-settings="true"]')!
    expect(dialog).not.toBeNull()
    const tabs = [...dialog.querySelectorAll<HTMLButtonElement>('[role="tab"]')]
    expect(tabs.map(t => t.textContent)).toEqual(['通用', '嵌入的字体', '组件库'])
    expect(tabs.every(t => t.querySelector('svg') !== null)).toBe(true)
    expect(dialog.querySelectorAll('[role="tab"] svg')).toHaveLength(3)

    // Defaults to General tab even when App.tsx passes initialTab="fonts".
    expect(tabs[0].getAttribute('aria-selected')).toBe('true')
    expect(dialog.querySelector('[data-testid="document-settings-general-panel"]')).not.toBeNull()

    // English copy matches Sketch 2026.4.2 labels.
    await act(async () => { interfacePreference.set({ locale: 'en' }) })
    expect(tabs.map(t => t.textContent)).toEqual(['General', 'Embedded Fonts', 'Libraries'])

    // Clicking Embedded Fonts switches to the font management panel cleanly.
    await act(async () => { tabs[1].click() })
    expect(tabs[1].getAttribute('aria-selected')).toBe('true')
    expect(dialog.querySelector('.font-management-panel')).not.toBeNull()

    // Negative control: standalone Color & HDR modal (initialTab="color") remains accessible in Sketch mode.
    await act(async () => {
      interfacePreference.set({ locale: 'zh-CN', uiMode: 'sketch' })
      root.render(<ColorPanel key="standalone-color" editor={editor} onClose={() => {}} exports={new ExportOwner()} initialTab="color" />)
      await flush()
    })
    const colorDialog = document.body.querySelector<HTMLElement>('[role="dialog"]')!
    expect(colorDialog.getAttribute('data-sketch-doc-settings')).toBeNull()
    expect(colorDialog.querySelectorAll('[role="tab"]')).toHaveLength(0)
    expect(colorDialog.textContent).toContain('色彩与 HDR')
  })
})
