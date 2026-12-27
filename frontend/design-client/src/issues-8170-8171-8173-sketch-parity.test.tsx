// @vitest-environment jsdom
// Regression tests for GitHub issues #8170, #8171, and #8173 (Sketch 2026 UI parity).
import { readFileSync } from 'node:fs'
import { URL as FileURL } from 'node:url'
import { act, createRef, type ReactElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import postcss, { type Declaration, type Rule } from 'postcss'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { Editor } from './engine'
import { interfacePreference } from './interface-preference'
import { blank, node, paint } from './model'
import { emptySystem } from './design-system'
import { SketchFindColor } from './SketchFindColor'
import { SketchMakeGridDialog } from './SketchMakeGridDialog'
import { SketchRotateCopiesDialog } from './SketchRotateCopiesDialog'
import { SketchComponentsView } from './SketchComponentsView'
import { requestMakeGrid, bindMakeGridDialog, type MakeGridTarget } from './sketch-make-grid'
import { requestRotateCopies } from './sketch-rotate-copies'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let host: HTMLDivElement
let root: Root
const editors: Editor[] = []

function makeEditor(doc = blank('Sketch parity')) {
  const editor = new Editor(doc)
  editors.push(editor)
  return editor
}

async function mount(element: ReactElement) {
  await act(async () => { root.render(element) })
}

function setField(input: HTMLInputElement, value: string) {
  act(() => {
    input.focus()
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, value)
    input.dispatchEvent(new Event('input', { bubbles: true }))
    input.dispatchEvent(new Event('change', { bubbles: true }))
  })
}

beforeEach(() => {
  localStorage.clear()
  interfacePreference.reset()
  interfacePreference.set({ uiMode: 'sketch', locale: 'zh-CN' })
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
})

afterEach(async () => {
  await act(async () => root.unmount())
  host.remove()
  document.body.replaceChildren()
  editors.splice(0).forEach(editor => editor.dispose())
  interfacePreference.reset()
  localStorage.clear()
  vi.restoreAllMocks()
})

describe('#8170 Sketch 2026 Find & Replace Color Dialog Parity', () => {
  test('Replace defaults to unset slashed swatch, compact 2-row form removes stacked wells/selects and Create Color Variable, and uses role="switch" toggles', async () => {
    const doc = blank('FindColor8170')
    doc.schemaVersion = 38
    const sys = doc.designSystem = emptySystem()
    sys.collections.brand = { name: 'Brand', modes: ['Light'], defaultMode: 'Light' }
    sys.activeModes.brand = 'Light'
    sys.variables.primary = { name: 'Primary', collection: 'brand', kind: 'color', values: { Light: '#6d45c5' } }
    const box = node('rectangle', 20, 20, 80, 60)
    box.fills = [paint('#6d45c5')]
    const box2 = node('rectangle', 120, 20, 80, 60)
    box2.fills = [paint('#22aa66')]
    doc.nodes = { [box.id]: box, [box2.id]: box2 }
    doc.pages[0].children = [box.id, box2.id]
    const editor = makeEditor(doc)
    editor.select([box.id])
    const close = vi.fn()

    await mount(<SketchFindColor editor={editor} doc={editor.state.doc} close={close} />)
    const dialog = document.body.querySelector<HTMLElement>('[role="dialog"].sketch-find-color')!
    expect(dialog).not.toBeNull()

    // 1. Replace defaults to unset empty slashed swatch and disables Replace button without showing "将更改 0 处".
    const findTrigger = dialog.querySelector<HTMLButtonElement>('[data-testid="sketch-find-color-trigger"]')!
    const replaceTrigger = dialog.querySelector<HTMLButtonElement>('[data-testid="sketch-replace-color-trigger"]')!
    expect(findTrigger.dataset.color).toBe('#6d45c5')
    expect(findTrigger.dataset.emptySwatch).toBeUndefined()
    expect(replaceTrigger.dataset.emptySwatch).toBe('true')
    expect(replaceTrigger.dataset.color).toBe('')
    expect(replaceTrigger.querySelector('svg line')).not.toBeNull()
    const replaceBtn = dialog.querySelector<HTMLButtonElement>('button.primary')!
    expect(replaceBtn.disabled).toBe(true)
    const status = dialog.querySelector<HTMLElement>('[role="status"]')!
    expect(status.textContent).toBe('请选择替换颜色。')
    expect(status.textContent).not.toContain('将更改 0 处')

    // 2. Compact 2-row form: zero .sketch-find-well, zero stacked <AppSelect> comboboxes or native <select>s.
    expect(dialog.querySelectorAll('.sketch-find-row')).toHaveLength(2)
    expect(dialog.querySelectorAll('.sketch-find-well')).toHaveLength(0)
    expect(dialog.querySelectorAll('select, [role="combobox"]')).toHaveLength(0)

    // 3. Exactly 2 macOS/Sketch toggle switches (role="switch"), zero plain checkboxes, zero "新建颜色变量".
    const checkboxes = [...dialog.querySelectorAll<HTMLInputElement>('input[type="checkbox"]')]
    expect(checkboxes).toHaveLength(2)
    expect(checkboxes.every(input => input.getAttribute('role') === 'switch')).toBe(true)
    expect(dialog.textContent).toContain('包括所有该颜色的不透明度')
    expect(dialog.textContent).toContain('保持原来的不透明度')
    expect(dialog.textContent).not.toContain('新建颜色变量')
    expect(dialog.textContent).not.toContain('Create Color Variable')

    // Selecting a replacement document color via popover updates swatch, status, and applies replacement.
    await act(async () => { replaceTrigger.click() })
    const popover = dialog.querySelector<HTMLElement>('[data-testid="sketch-replace-color-popover"]')!
    expect(popover).not.toBeNull()
    const greenOption = [...popover.querySelectorAll<HTMLButtonElement>('[data-testid="sketch-replace-document-color-menu"] [role="option"]')]
      .find(option => option.textContent === '#22aa66')!
    expect(greenOption).toBeDefined()
    await act(async () => { greenOption.click() })
    expect(dialog.querySelector('[data-testid="sketch-replace-color-popover"]')).toBeNull()
    expect(replaceTrigger.dataset.emptySwatch).toBeUndefined()
    expect(replaceTrigger.dataset.color).toBe('#22aa66')
    expect(status.textContent).toContain('将更改 1 处')
    expect(replaceBtn.disabled).toBe(false)

    await act(async () => { replaceBtn.click() })
    expect(close).toHaveBeenCalledTimes(1)
    expect(editor.state.doc.nodes[box.id].fills[0].color).toBe('#22aa66')
  })

  test('Escape closes an open color popover without dismissing the Find & Replace dialog', async () => {
    const doc = blank('FindColorEscape')
    const box = node('rectangle', 0, 0, 50, 50)
    box.fills = [paint('#123456')]
    doc.nodes[box.id] = box
    doc.pages[0].children = [box.id]
    const editor = makeEditor(doc)
    editor.select([box.id])
    const close = vi.fn()

    await mount(<SketchFindColor editor={editor} doc={editor.state.doc} close={close} />)
    const dialog = document.body.querySelector<HTMLElement>('[role="dialog"].sketch-find-color')!
    const replaceTrigger = dialog.querySelector<HTMLButtonElement>('[data-testid="sketch-replace-color-trigger"]')!
    await act(async () => { replaceTrigger.click() })
    expect(dialog.querySelector('[data-testid="sketch-replace-color-popover"]')).not.toBeNull()

    await act(async () => {
      dialog.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))
    })
    expect(dialog.querySelector('[data-testid="sketch-replace-color-popover"]')).toBeNull()
    expect(close).not.toHaveBeenCalled()

    // Second Escape closes the dialog.
    await act(async () => {
      dialog.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))
    })
    expect(close).toHaveBeenCalledTimes(1)
  })
})

describe('#8171 Sketch 2026 Make Grid & Rotate Copies Floating HUD Parity', () => {
  test('Make Grid uses 0 default gap for single selection, preserves inferred gap for existing lattice, and renders columns-first 2x2 icon HUD with single Done button', async () => {
    const doc = blank('MakeGrid8171')
    const single = node('rectangle', 20, 30, 50, 40)
    const pairA = node('rectangle', 200, 30, 50, 40)
    const pairB = node('rectangle', 268, 30, 50, 40) // gapX = 18
    doc.nodes = { [single.id]: single, [pairA.id]: pairA, [pairB.id]: pairB }
    doc.pages[0].children = [single.id, pairA.id, pairB.id]
    const editor = makeEditor(doc)

    // Verify existing lattice still infers real gap (18), while single selection defaults to 0.
    editor.select([pairA.id, pairB.id])
    let captured: MakeGridTarget | undefined
    const unbind = bindMakeGridDialog(editor, target => { captured = target })
    requestMakeGrid(editor)
    unbind()
    expect(captured?.source.existing).toEqual({ rows: 1, columns: 2, gapX: 18, gapY: 0 })

    // Single selection mounts compact Make Grid HUD.
    editor.select([single.id])
    await mount(<SketchMakeGridDialog editor={editor} />)
    await act(async () => { requestMakeGrid(editor) })

    const dialog = document.querySelector<HTMLElement>('[data-testid="make-grid-dialog"]')!
    expect(dialog).not.toBeNull()
    expect(dialog.classList.contains('sketch-compact-hud')).toBe(true)
    expect(dialog.parentElement?.classList.contains('sketch-compact-hud-layer')).toBe(true)

    // No instructional paragraph.
    expect(dialog.textContent).not.toContain('画布上的虚线是网格预览')
    expect(dialog.textContent).not.toContain('Dashed outlines')

    // Columns-first 2x2 icon fields with default values [2, 2, 0, 0].
    const inputs = [...dialog.querySelectorAll<HTMLInputElement>('input[role="spinbutton"]')]
    expect(inputs.map(input => input.getAttribute('aria-label'))).toEqual(['列数', '行数', '水平间距', '垂直间距'])
    expect(inputs.map(input => input.value)).toEqual(['2', '2', '0', '0'])
    expect(dialog.querySelectorAll('.sketch-hud-icon-field .sketch-hud-field-icon svg')).toHaveLength(4)

    // Only Close (×) in header + single full-width Done button (no duplicate Cancel button).
    const buttons = [...dialog.querySelectorAll<HTMLButtonElement>('button')]
    expect(buttons.map(btn => btn.textContent?.trim())).toEqual(['×', '完成'])
    expect(dialog.textContent).not.toContain('取消')
    expect(dialog.textContent).not.toContain('生成网格')

    // Confirming creates a tightly-tiled 2×2 grid with 0 gap.
    await act(async () => { dialog.querySelector<HTMLButtonElement>('button[type="submit"]')!.click() })
    expect(document.querySelector('[data-testid="make-grid-dialog"]')).toBeNull()
    expect(editor.state.selection).toHaveLength(4)
    expect(editor.state.selection.map(id => editor.state.doc.nodes[id].transform.slice(4))).toEqual([
      [20, 30], [70, 30], [20, 70], [70, 70],
    ])
  })

  test('Rotate Copies renders compact single-row HUD with collapsed center coordinates and single Done button', async () => {
    const doc = blank('RotateCopies8171')
    const box = node('rectangle', 40, 40, 40, 40)
    doc.nodes[box.id] = box
    doc.pages[0].children = [box.id]
    const editor = makeEditor(doc)
    editor.select([box.id])

    await mount(<SketchRotateCopiesDialog editor={editor} />)
    await act(async () => { requestRotateCopies(editor) })

    const dialog = document.querySelector<HTMLElement>('[data-testid="rotate-copies-dialog"]')!
    expect(dialog).not.toBeNull()
    expect(dialog.classList.contains('sketch-compact-hud')).toBe(true)
    expect(dialog.parentElement?.classList.contains('sketch-compact-hud-layer')).toBe(true)

    // Zero instructional paragraph, zero center X/Y inputs in default collapsed state.
    expect(dialog.textContent).not.toContain('画布上的虚线是副本预览')
    expect(dialog.querySelectorAll('input')).toHaveLength(1)
    const copiesInput = dialog.querySelector<HTMLInputElement>('input[aria-label="副本数量"]')!
    expect(copiesInput).not.toBeNull()
    expect(dialog.querySelector('.sketch-hud-copies-row .sketch-hud-field-icon svg')).not.toBeNull()
    expect(dialog.querySelector('[role="status"]')?.textContent).toBe('将生成共 7 个图层。')

    // No duplicate Cancel button; submit button is "完成".
    const submitBtn = dialog.querySelector<HTMLButtonElement>('button[type="submit"]')!
    expect(submitBtn.textContent?.trim()).toBe('完成')
    expect(dialog.textContent).not.toContain('取消')

    // Expanding center coordinates exposes X/Y cleanly.
    const toggle = dialog.querySelector<HTMLButtonElement>('[data-testid="rotate-copies-center-toggle"]')!
    expect(toggle.getAttribute('aria-expanded')).toBe('false')
    await act(async () => { toggle.click() })
    expect(toggle.getAttribute('aria-expanded')).toBe('true')
    expect(dialog.querySelector('input[aria-label="旋转中心 X"]')).not.toBeNull()
    expect(dialog.querySelector('input[aria-label="旋转中心 Y"]')).not.toBeNull()

    // English locale uses "Done" and "Copies".
    await act(async () => { interfacePreference.set({ locale: 'en' }) })
    expect(dialog.querySelector<HTMLButtonElement>('button[type="submit"]')?.textContent?.trim()).toBe('Done')
    setField(dialog.querySelector<HTMLInputElement>('input[aria-label="Copies"]')!, '2')
    expect(dialog.querySelector('[role="status"]')?.textContent).toBe('This creates 3 layers in total.')
  })

  test('frame-presets.css sizes compact HUD to 220px and docks clear of center preview', () => {
    const css = postcss.parse(readFileSync(new FileURL('./frame-presets.css', import.meta.url), 'utf8'))
    const declsFor = (selector: string) => {
      const result: Record<string, string> = {}
      css.walkRules((rule: Rule) => {
        if (rule.parent?.type === 'atrule') return
        if (rule.selector.replace(/\s+/g, ' ').trim() !== selector) return
        rule.nodes.filter((n): n is Declaration => n.type === 'decl').forEach(d => { result[d.prop] = d.value })
      })
      return result
    }
    expect(declsFor('.frame-preset-panel.sketch-replacement-panel.rotate-copies-floating-hud.sketch-compact-hud').width).toBe('220px')
    const layer = declsFor('.rotate-copies-floating-layer.sketch-compact-hud-layer')
    expect(layer.left).toBe('auto')
    expect(layer.right).toContain('var(--workspace-inspector-width')
    expect(layer.transform).toBe('none')
  })
})

describe('#8173 Sketch 2026 Components View 3-Column Layout & Right Inspector Parity', () => {
  test('empty document left sidebar is clean, right inspector keeps structured disabled fields + Background (App Appearance), and center empty state shows large category icon', async () => {
    const doc = blank('Components8173')
    const editor = makeEditor(doc)
    const onReturnToCanvas = vi.fn()
    const onManageLibraries = vi.fn()

    await mount(
      <SketchComponentsView
        document={editor.authoredDocument}
        editor={editor}
        category="symbols"
        onCategory={() => {}}
        searchField={createRef<HTMLInputElement>()}
        onInsert={() => {}}
        onReturnToCanvas={onReturnToCanvas}
        onManageLibraries={onManageLibraries}
      />,
    )

    // 1. Left sidebar has ONLY heading "组件" and "所有组件": no import/manage pills, no source dropdown, no backdrop buttons, no collapse-all bar, no search input.
    const left = host.querySelector<HTMLElement>('aside.sketch-asset-folders')!
    expect(left).not.toBeNull()
    expect(left.querySelector('h3')?.textContent).toBe('组件')
    expect(left.querySelectorAll('.asset-directory')).toHaveLength(1)
    expect(left.querySelector('.asset-folder')?.textContent).toContain('所有组件')
    expect(left.querySelector('.sketch-components-library-import')).toBeNull()
    expect(left.querySelector('.sketch-components-library-manage')).toBeNull()
    expect(left.querySelector('[data-testid="sketch-components-source"]')).toBeNull()
    expect(left.querySelector('.asset-preview-backdrop')).toBeNull()
    expect(left.querySelector('[data-testid="collapse-all-groups"]')).toBeNull()
    expect(left.querySelector('input.sketch-component-search')).toBeNull()

    // Library actions are folded into secondary toolbar menu.
    const libMenuTrigger = host.querySelector<HTMLButtonElement>('[data-testid="sketch-components-library-menu"]')!
    expect(libMenuTrigger).not.toBeNull()
    await act(async () => { libMenuTrigger.click() })
    expect(document.querySelector('[role="menuitem"][data-menu-command="import-library"]')).not.toBeNull()
    const manageItem = document.querySelector<HTMLButtonElement>('[role="menuitem"][data-menu-command="manage-libraries"]')!
    expect(manageItem).not.toBeNull()
    await act(async () => { manageItem.click() })
    expect(onManageLibraries).toHaveBeenCalledTimes(1)

    // 2. Right inspector keeps structured disabled name & description fields with "无选择" placeholder and Background dropdown defaulting to "应用外观".
    const inspector = host.querySelector<HTMLElement>('aside.sketch-asset-inspector')!
    expect(inspector).not.toBeNull()
    expect(inspector.querySelector('.asset-inspector-empty')).toBeNull()
    expect(inspector.querySelector('h3')?.textContent).toBe('组件')
    const nameInput = inspector.querySelector<HTMLInputElement>('input[aria-label="资源名称"]')!
    const keywordsInput = inspector.querySelector<HTMLTextAreaElement>('textarea[aria-label="资源关键词"]')!
    expect(nameInput.disabled).toBe(true)
    expect(keywordsInput.disabled).toBe(true)
    expect(nameInput.placeholder).toBe('无选择')
    expect(keywordsInput.placeholder).toBe('无选择')

    const backdropTrigger = inspector.querySelector<HTMLButtonElement>('[data-testid="asset-preview-backdrop"]')!
    expect(backdropTrigger).not.toBeNull()
    expect(backdropTrigger.textContent).toContain('应用外观')
    await act(async () => { backdropTrigger.click() })
    const backdropMenu = document.querySelector<HTMLElement>('[data-testid="asset-preview-backdrop-menu"]')!
    expect([...backdropMenu.querySelectorAll<HTMLButtonElement>('[role="option"]')].map(opt => [opt.dataset.value, opt.textContent])).toEqual([
      ['app', '应用外观'],
      ['light', '浅色'],
      ['dark', '深色'],
      ['checker', '透明棋盘格'],
    ])
    await act(async () => { backdropTrigger.click() })

    // 3. Center empty state renders large grayscale category SVG badge + Sketch 2026 copy + "转到画布" button.
    const empty = host.querySelector<HTMLElement>('[data-testid="sketch-asset-empty"]')!
    expect(empty.querySelector('[data-testid="sketch-asset-empty-icon"] svg')).not.toBeNull()
    expect(empty.querySelector('.sketch-asset-empty-title')?.textContent).toBe('没有组件')
    expect(empty.querySelector('.sketch-asset-empty-hint')?.textContent).toBe('本文档不包含任何组件。您可以在画布上创建。')
    const goCanvas = empty.querySelector<HTMLButtonElement>('[data-testid="sketch-assets-go-to-canvas"]')!
    expect(goCanvas.textContent).toBe('转到画布')
    await act(async () => { goCanvas.click() })
    expect(onReturnToCanvas).toHaveBeenCalledTimes(1)

    // English locale keeps structured empty placeholders and Background options localized.
    await act(async () => { interfacePreference.set({ locale: 'en' }) })
    expect(inspector.querySelector<HTMLInputElement>('input[aria-label="Asset name"]')?.placeholder).toBe('No selection')
    expect(inspector.querySelector<HTMLTextAreaElement>('textarea[aria-label="Asset keywords"]')?.placeholder).toBe('No selection')
    expect(inspector.querySelector<HTMLButtonElement>('[data-testid="asset-preview-backdrop"]')?.textContent).toContain('App Appearance')
  })

  test('right inspector Background dropdown drives asset card preview backdrop and non-symbol empty states also render large category icon', async () => {
    const doc = blank('BackdropDrive8173')
    const comp = node('frame', 0, 0, 80, 40)
    comp.name = 'Primary Button'
    comp.component = { variants: {}, properties: {} }
    doc.nodes[comp.id] = comp
    doc.pages[0].children = [comp.id]
    const editor = makeEditor(doc)

    await mount(
      <SketchComponentsView
        document={editor.authoredDocument}
        editor={editor}
        category="symbols"
        onCategory={() => {}}
        searchField={createRef<HTMLInputElement>()}
        onInsert={() => {}}
      />,
    )

    const preview = () => host.querySelector<HTMLElement>('.asset-preview')!
    expect(preview().dataset.previewBackdrop).toBe('app')

    for (const next of ['dark', 'light', 'checker', 'app'] as const) {
      await act(async () => { host.querySelector<HTMLButtonElement>('.sketch-asset-inspector [data-testid="asset-preview-backdrop"]')!.click() })
      await act(async () => {
        document.querySelector<HTMLButtonElement>(`[data-testid="asset-preview-backdrop-menu"] [role="option"][data-value="${next}"]`)!.click()
      })
      expect(preview().dataset.previewBackdrop).toBe(next)
    }

    // Switching to an empty non-symbol category also renders the large grayscale category SVG icon.
    await mount(
      <SketchComponentsView
        document={editor.authoredDocument}
        editor={editor}
        category="color"
        onCategory={() => {}}
        searchField={createRef<HTMLInputElement>()}
        onInsert={() => {}}
      />,
    )
    const colorEmpty = host.querySelector<HTMLElement>('[data-testid="sketch-asset-empty"]')!
    expect(colorEmpty.querySelector('[data-testid="sketch-asset-empty-icon"] svg')).not.toBeNull()
    expect(colorEmpty.querySelector('.sketch-asset-empty-title')?.textContent).toBe('没有颜色变量')
  })
})
