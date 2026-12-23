// @vitest-environment jsdom
// Regression suite for #5192: multi-selection export lock guard, localized
// duplicate-filename error with status reset, All Assets semantic scale filter
// labels, and the dark-mode canvas text-link pill surface/vertical clearance.
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import postcss, { type Declaration, type Rule } from 'postcss'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { AllAssetsExport } from './AllAssetsExport'
import { CanvasSelectionFloatingActions } from './CanvasSelectionFloatingActions'
import { Editor } from './engine'
import { setSketchExportSize } from './export-metadata'
import { interfacePreference } from './interface-preference'
import { blank, node, type DesignDocument } from './model'
import { MultiSelectionExportPanel } from './MultiSelectionExportPanel'
import { PendingEditContext } from './pending-edit-context'
import { allAssetScaleFilterValue, allAssetScaleLabel } from './all-assets-plan'

const dir = path.dirname(fileURLToPath(import.meta.url))
const buildMultiSelectionExportFilesMock = vi.hoisted(() => vi.fn())
vi.mock('./multi-selection-export', () => ({
  buildMultiSelectionExportFiles: buildMultiSelectionExportFilesMock,
}))

const roots: Root[] = []
const editors: Editor[] = []

function makeEditor(doc: DesignDocument) {
  const editor = new Editor(doc)
  editors.push(editor)
  return editor
}

async function render(element: ReturnType<typeof MultiSelectionExportPanel> | ReturnType<typeof AllAssetsExport> | ReturnType<typeof CanvasSelectionFloatingActions>) {
  const root = createRoot(document.getElementById('root')!)
  roots.push(root)
  await act(async () => { root.render(element) })
}

beforeEach(() => {
  document.body.innerHTML = '<div id="root"></div>'
  interfacePreference.set({ locale: 'en', uiMode: 'figma' })
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  buildMultiSelectionExportFilesMock.mockReset()
})

afterEach(async () => {
  for (const root of roots.splice(0)) await act(async () => { root.unmount() })
  for (const editor of editors.splice(0)) editor.dispose()
  interfacePreference.reset()
  vi.restoreAllMocks()
  document.body.replaceChildren()
})

describe('#5192 multi-selection export', () => {
  test('a selection containing a locked layer disables every export-setting write and never mutates locked settings', async () => {
    const doc = blank('LockedMultiExport')
    const unlocked = node('rectangle', 0, 0, 80, 60)
    unlocked.name = 'r1'
    unlocked.exportSettings = [{ id: 'r1-png', format: 'png', scale: 1, suffix: '' }]
    const locked = node('rectangle', 120, 0, 80, 60)
    locked.name = 'r2'
    locked.locked = true
    locked.exportSettings = [{ id: 'r2-png', format: 'png', scale: 1, suffix: '' }]
    doc.nodes = { [unlocked.id]: unlocked, [locked.id]: locked }
    doc.pages[0].children = [unlocked.id, locked.id]
    const editor = makeEditor(doc)
    editor.select([unlocked.id, locked.id])

    await render(
      <PendingEditContext.Provider value={editor}>
        <MultiSelectionExportPanel editor={editor} nodes={[unlocked, locked]} sketch={false} removeStacks={false} />
      </PendingEditContext.Provider>,
    )

    const run = document.querySelector<HTMLButtonElement>('[data-testid="multi-export-run"]')!
    const add = document.querySelector<HTMLButtonElement>('button[aria-label="Add export setting to selection"]')!
    const suffix = document.querySelector<HTMLInputElement>('[data-testid="multi-export-suffix-0"]')!
    const format = document.querySelector<HTMLButtonElement>('[data-testid="multi-export-format-0"]')!
    const remove = document.querySelector<HTMLButtonElement>('button[aria-label="Remove export setting 1"]')!
    const presets = document.querySelector<HTMLButtonElement>('[data-testid="multi-export-presets"]')!
    const scale = document.querySelector<HTMLButtonElement>('[data-testid="multi-export-scale"]')!

    expect(run.disabled).toBe(false)
    expect(add.disabled).toBe(true)
    expect(suffix.disabled).toBe(true)
    expect(format.disabled).toBe(true)
    expect(remove.disabled).toBe(true)
    expect(presets.disabled).toBe(true)
    expect(scale.disabled).toBe(true)

    // Even a direct dispatch cannot bypass the guard and mutate either layer.
    await act(async () => { add.dispatchEvent(new MouseEvent('click', { bubbles: true })) })
    expect(editor.state.doc.nodes[locked.id].exportSettings).toHaveLength(1)
    expect(editor.state.doc.nodes[unlocked.id].exportSettings).toHaveLength(1)
    expect(editor.state.version).toBe(0)
  })

  test('duplicate-filename validation error is localized in English and clears Preparing status', async () => {
    buildMultiSelectionExportFilesMock.mockRejectedValueOnce(new Error('导出设置生成了同名文件，请填写不同后缀'))
    const doc = blank('DuplicateMultiExport')
    const first = node('rectangle', 0, 0, 80, 60)
    const second = node('rectangle', 120, 0, 80, 60)
    first.name = second.name = 'same'
    first.exportSettings = [{ id: 'first-png', format: 'png', scale: 1, suffix: '' }]
    second.exportSettings = [{ id: 'second-png', format: 'png', scale: 1, suffix: '' }]
    doc.nodes = { [first.id]: first, [second.id]: second }
    doc.pages[0].children = [first.id, second.id]
    const editor = makeEditor(doc)
    editor.select([first.id, second.id])

    await render(
      <PendingEditContext.Provider value={editor}>
        <MultiSelectionExportPanel editor={editor} nodes={[first, second]} sketch={false} removeStacks={false} />
      </PendingEditContext.Provider>,
    )

    const run = document.querySelector<HTMLButtonElement>('[data-testid="multi-export-run"]')!
    expect(run.disabled).toBe(false)
    await act(async () => { run.click() })
    await vi.waitFor(() => expect(document.querySelector('.multi-export-error')?.textContent)
      .toContain('Export settings produced files with the same name'))
    const error = document.querySelector('.multi-export-error')!.textContent!
    expect(error).toContain('Use different suffixes.')
    expect(error).not.toContain('导出设置')
    expect(document.querySelector('.multi-export-status')).toBeNull()
    expect(document.body.textContent).not.toContain('Preparing export')
  })
})

describe('#5192 All Assets scale filter', () => {
  test('width/height presets keep semantic labels and raw IEEE-754 multipliers never leak', async () => {
    expect(allAssetScaleLabel({ absoluteSize: { unit: 'w', value: 512 }, scale: 512 / 300 })).toBe('512w')
    expect(allAssetScaleFilterValue({ absoluteSize: { unit: 'w', value: 512 }, scale: 512 / 300 })).toBe('512w')
    expect(allAssetScaleLabel({ scale: 1.7066666666666668 })).toBe('1.71x')
    expect(allAssetScaleLabel({ scale: 1.5 })).toBe('1.5x')

    const doc = blank('AllAssetsScale')
    doc.schemaVersion = 10
    const rect = node('rectangle', 0, 0, 300, 200)
    rect.name = 'Rect'
    rect.exportSettings = [
      { id: 'one', format: 'png', scale: 1, suffix: '@one' },
      { id: 'width', format: 'png', scale: 0, suffix: '@wide' },
    ]
    setSketchExportSize(doc, rect, 1, { unit: 'w', value: 512 })
    doc.nodes = { [rect.id]: rect }
    doc.pages[0].children = [rect.id]
    const editor = makeEditor(doc)

    await render(<AllAssetsExport editor={editor} />)
    const trigger = document.querySelector<HTMLButtonElement>('button[aria-label="Filter assets by scale"]')!
    expect(trigger).not.toBeNull()
    await act(async () => { trigger.click() })
    const options = [...document.querySelectorAll<HTMLButtonElement>(
      '[role="listbox"][aria-label="Filter assets by scale"] [role="option"]',
    )]
    expect(options.map(option => option.textContent)).toEqual(['All scales', '1x', '512w'])
    expect(options.map(option => option.textContent).join(' ')).not.toContain('1.706')

    await act(async () => {
      options.find(option => option.textContent === '512w')!.click()
    })
    await vi.waitFor(() => expect(document.querySelector('[aria-label="Rect PNG 512w @wide"]')).not.toBeNull())
    expect(document.querySelector('[aria-label="Rect PNG 1x @one"]')).toBeNull()
  })
})

describe('#5192 canvas text-link pill', () => {
  function parseHexRgb(hex: string): [number, number, number] {
    const clean = hex.trim().replace(/^#/, '')
    const full = clean.length === 3 ? clean.split('').map(char => char + char).join('') : clean
    return [parseInt(full.slice(0, 2), 16), parseInt(full.slice(2, 4), 16), parseInt(full.slice(4, 6), 16)]
  }

  function contrast(a: string, b: string) {
    const luminance = (hex: string) => {
      const linear = parseHexRgb(hex).map(channel => {
        const scaled = channel / 255
        return scaled <= 0.03928 ? scaled / 12.92 : ((scaled + 0.055) / 1.055) ** 2.4
      })
      return 0.2126 * linear[0] + 0.7152 * linear[1] + 0.0722 * linear[2]
    }
    const la = luminance(a), lb = luminance(b)
    return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05)
  }

  test('link pill sits below the selection size pill with vertical clearance', async () => {
    const doc = blank('LinkPillClearance')
    const text = node('text', 0, 0, 200, 32)
    text.name = 'LinkedTitle'
    text.text = 'LinkedTitle'
    text.textRuns = [{ start: 0, end: text.text.length, link: 'https://example.com' }]
    doc.nodes = { [text.id]: text }
    doc.pages[0].children = [text.id]
    const editor = makeEditor(doc)

    await render(
      <CanvasSelectionFloatingActions
        editor={editor}
        node={text}
        matrix={[1, 0, 0, 1, 0, 100]}
        uiMode="figma"
        locale="en"
        displayView={{ x: 0, y: 0, zoom: 1 }}
        size={{ width: 800, height: 600 }}
        onRestoreFocus={() => {}}
      />,
    )

    const pill = document.querySelector<HTMLButtonElement>('[data-testid="canvas-text-link-pill"]')!
    expect(pill).not.toBeNull()
    expect(pill.textContent).toBe('Open link: https://example.com')
    const match = /translate3d\([-\d.]+px,\s*([-\d.]+)px,\s*0\)/.exec(pill.style.transform)
    expect(match).not.toBeNull()
    const top = Number(match![1])
    const anchorScreenY = 100 + text.height
    const sizePillBottom = anchorScreenY + 26
    expect(top).toBe(anchorScreenY + 34)
    expect(top).toBeGreaterThanOrEqual(sizePillBottom + 8)
  })

  test('dark CSS defines an opaque surface, border, shadow and high-contrast text', () => {
    const css = postcss.parse(fs.readFileSync(path.join(dir, 'figma-editor-workspace.css'), 'utf8'))
    const declsOf = (rule: Rule) => Object.fromEntries(
      rule.nodes.filter((node): node is Declaration => node.type === 'decl').map(node => [node.prop, node.value]),
    )
    const find = (selector: string) => {
      let found: Rule | undefined
      css.walkRules(rule => {
        if (rule.selector.replace(/\s+/g, ' ').trim() === selector) found = rule
      })
      return found
    }

    const base = find('.canvas-text-link-pill')
    const dark = find(':root[data-figma-appearance="dark"] .canvas-text-link-pill')
    expect(base).toBeDefined()
    expect(dark).toBeDefined()
    for (const rule of [base!, dark!]) {
      const decls = declsOf(rule)
      expect(decls.background).toBe('#1e1e1e')
      expect(decls.color).toBe('#ffffff')
      expect(decls.border).toMatch(/^1px solid #[0-9a-f]{6}$/i)
      expect(decls['box-shadow']).toBeTruthy()
      expect(decls['box-shadow']).not.toBe('none')
      expect(contrast(decls.color, decls.background)).toBeGreaterThanOrEqual(4.5)
    }
    expect(find(':root[data-figma-appearance="dark"] .canvas-text-link-pill:hover:not(:disabled)')).toBeDefined()
  })
})
