// @vitest-environment jsdom
// Mounted React/jsdom regression contracts for #8135, #8137, and #8138.
// Verification scope: jsdom DOM, state, and undo invariants; no real-GPU Electron acceptance claimed.
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { ColorPanel } from './ColorPanel'
import { Inspector } from './Inspector'
import { PageList } from './PageList'
import { SketchPrototypePopup } from './SketchPrototypePopup'
import { Editor } from './engine'
import { ExportOwner } from './export-ownership'
import { userPages } from './fig-document'
import { interfacePreference } from './interface-preference'
import { blank, effect, node, paint, type DesignDocument } from './model'
import { pageMenuActions, pageMenuGroups } from './page-menu'
import { PendingEditContext } from './pending-edit-context'
import { sketchInspectorCollapseStore } from './sketch-inspector-collapse'

const trackedEditors: Editor[] = []
const trackedExports: ExportOwner[] = []
let root: Root | null = null
let host: HTMLDivElement | null = null

function trackEditor(doc: DesignDocument): Editor {
  const editor = new Editor(doc)
  trackedEditors.push(editor)
  return editor
}

function trackExportOwner(editor: Editor): ExportOwner {
  const owner = new ExportOwner()
  owner.activate(editor)
  trackedExports.push(owner)
  return owner
}

beforeEach(() => {
  ;(globalThis as unknown as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true
  interfacePreference.reset()
  sketchInspectorCollapseStore.reset()
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
})

afterEach(async () => {
  if (root) {
    await act(async () => {
      root?.unmount()
    })
    root = null
  }
  host?.remove()
  host = null
  document.body.innerHTML = ''
  for (const owner of trackedExports.splice(0)) owner.dispose()
  for (const editor of trackedEditors.splice(0)) editor.dispose()
  interfacePreference.reset()
  sketchInspectorCollapseStore.reset()
  vi.restoreAllMocks()
})

describe('#8135 Dual-layout page context menu & page row chrome parity', () => {
  test('pageMenuActions and pageMenuGroups isolate Sketch from Figma-only commands and group Figma menus cleanly', () => {
    expect(pageMenuActions('sketch', 0, 1)).toEqual(['duplicate', 'rename'])
    expect(pageMenuGroups('sketch', 0, 1)).toEqual([['duplicate', 'rename']])

    expect(pageMenuActions('sketch', 0, 2)).toEqual(['duplicate', 'rename', 'move-up', 'move-down', 'delete'])
    expect(pageMenuGroups('sketch', 0, 2)).toEqual([
      ['duplicate', 'rename'],
      ['move-up', 'move-down'],
      ['delete'],
    ])

    expect(pageMenuGroups('figma', 0, 1, true)).toEqual([
      ['copy-link'],
      ['rename', 'duplicate', 'add-divider', 'export-page'],
      ['delete'],
    ])
    expect(pageMenuGroups('figma', 0, 1, false)).toEqual([
      ['rename', 'duplicate', 'add-divider', 'export-page'],
      ['delete'],
    ])
  })

  test('Sketch single-page menu has only 2 items with leading icons, Figma menu has group separators, and neither layout injects AI pill or options button on page rows', async () => {
    const editor = trackEditor(blank('Page Parity'))
    const [onlyPage] = userPages(editor.state.doc)

    // Sketch single-page
    interfacePreference.set({ uiMode: 'sketch', locale: 'zh-CN' })
    await act(async () => {
      root?.render(<PageList editor={editor} onRename={() => {}} defaultExpanded />)
    })

    const sketchRow = document.querySelector<HTMLElement>(`[data-layer-drop-page="${onlyPage.id}"]`)
    expect(sketchRow).not.toBeNull()
    expect(sketchRow?.querySelector('button.page-ai')).toBeNull()
    expect(sketchRow?.querySelector('button.page-options')).toBeNull()

    await act(async () => {
      sketchRow?.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 32, clientY: 64, button: 2 }))
    })
    const sketchMenu = document.querySelector<HTMLElement>('.page-menu')
    expect(sketchMenu).not.toBeNull()
    const sketchItems = [...(sketchMenu?.querySelectorAll<HTMLButtonElement>('[role="menuitem"]') ?? [])]
    expect(sketchItems.map(item => item.textContent)).toEqual(['复制页面', '重命名页面'])
    expect(sketchMenu?.querySelectorAll('[role="menuitem"] svg')).toHaveLength(2)
    expect(sketchMenu?.querySelectorAll('[role="separator"]')).toHaveLength(0)

    // Close menu and verify Figma single-page with host link has 2 separators (3 groups)
    await act(async () => {
      sketchMenu?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))
    })
    interfacePreference.set({ uiMode: 'figma', locale: 'zh-CN' })
    const hostLink = (page: { id: string }) => `futureox-design://doc?page-id=${page.id}`
    await act(async () => {
      root?.render(<PageList editor={editor} onRename={() => {}} defaultExpanded pageLink={hostLink} />)
    })
    const figmaRow = document.querySelector<HTMLElement>(`[data-layer-drop-page="${onlyPage.id}"]`)
    expect(figmaRow?.querySelector('button.page-ai')).toBeNull()
    expect(figmaRow?.querySelector('button.page-options')).toBeNull()

    await act(async () => {
      figmaRow?.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 32, clientY: 64, button: 2 }))
    })
    const figmaMenu = document.querySelector<HTMLElement>('.page-menu')
    expect(figmaMenu).not.toBeNull()
    const figmaItems = [...(figmaMenu?.querySelectorAll<HTMLButtonElement>('[role="menuitem"]') ?? [])]
    expect(figmaItems.map(item => item.textContent)).toEqual([
      '复制页面链接',
      '重命名页面',
      '复制页面',
      '添加分隔线',
      '导出页面…',
      '删除页面',
    ])
    expect(figmaMenu?.querySelectorAll('[role="separator"]')).toHaveLength(2)

    // Local-only Figma (no host pageLink): omits copy-link and uses 1 separator before Delete (no leading orphan separator)
    await act(async () => {
      figmaMenu?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))
    })
    await act(async () => {
      root?.render(<PageList editor={editor} onRename={() => {}} defaultExpanded />)
    })
    const localFigmaRow = document.querySelector<HTMLElement>(`[data-layer-drop-page="${onlyPage.id}"]`)
    await act(async () => {
      localFigmaRow?.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 32, clientY: 64, button: 2 }))
    })
    const localMenu = document.querySelector<HTMLElement>('.page-menu')
    expect(localMenu?.querySelector('[data-page-menu-action="copy-link"]')).toBeNull()
    expect(localMenu?.querySelectorAll('[role="separator"]')).toHaveLength(1)
    expect(localMenu?.firstElementChild?.getAttribute('role')).toBe('menuitem')
  })
})

describe('#8137 Sketch 2026 effects compaction & blur popover parity', () => {
  test('empty Sketch shape renders compact 3-header effects without placeholder paragraphs, and mounts Fade / Noise / Color Adjust on demand from Effects +', async () => {
    interfacePreference.set({ uiMode: 'sketch', locale: 'zh-CN' })
    const doc = blank('Sketch Empty Effects')
    const rect = node('rectangle', 20, 20, 120, 80)
    rect.fills = [paint('#4f46e5')]
    doc.nodes[rect.id] = rect
    doc.pages[0].children = [rect.id]
    const editor = trackEditor(doc)
    editor.select([rect.id])

    const renderInspector = async () => {
      await act(async () => {
        root?.render(
          <PendingEditContext.Provider value={editor}>
            <Inspector editor={editor} />
          </PendingEditContext.Provider>,
        )
      })
    }
    await renderInspector()

    const sections = [...document.querySelectorAll<HTMLElement>('[data-property-section]')].map(el => el.dataset.propertySection)
    expect(sections).toContain('shadows')
    expect(sections).toContain('inner-shadows')
    expect(sections).toContain('blur')
    expect(sections).not.toContain('fade')
    expect(sections).not.toContain('noise-texture')
    expect(sections).not.toContain('color-adjust')

    const text = document.body.textContent ?? ''
    for (const placeholder of ['无阴影', '无内阴影', '无渐隐', '无噪声或纹理', '无模糊']) {
      expect(text).not.toContain(placeholder)
    }

    // Add Noise on demand from Effects +
    const chooseEffect = async (value: string) => {
      const addTrigger = document.querySelector<HTMLButtonElement>('[data-property-section="blur"] button[role="combobox"][aria-label="添加效果"]')
      expect(addTrigger).not.toBeNull()
      await act(async () => { addTrigger?.click() })
      const opt = document.querySelector<HTMLButtonElement>(`[role="listbox"][aria-label="添加效果"] [role="option"][data-value="${value}"]`)
      expect(opt).not.toBeNull()
      await act(async () => { opt?.click() })
      await renderInspector()
    }

    await chooseEffect('noise')
    expect(document.querySelector('[data-property-section="noise-texture"]')).not.toBeNull()

    await chooseEffect('color-controls')
    expect(document.querySelector('[data-property-section="color-adjust"]')).not.toBeNull()

    await chooseEffect('fade')
    expect(document.querySelector('[data-property-section="fade"]')).not.toBeNull()
  })

  test('Sketch blur row removes duplicate inline blur-type select, hosts interactive blur-type combobox in popover header, and renders icon-only segmented modes', async () => {
    interfacePreference.set({ uiMode: 'sketch', locale: 'zh-CN' })
    const doc = blank('Sketch Blur Popover')
    const rect = node('rectangle', 20, 20, 120, 80)
    rect.effects = [effect('gaussian-blur')]
    doc.nodes[rect.id] = rect
    doc.pages[0].children = [rect.id]
    const editor = trackEditor(doc)
    editor.select([rect.id])

    const renderInspector = async () => {
      await act(async () => {
        root?.render(
          <PendingEditContext.Provider value={editor}>
            <Inspector editor={editor} />
          </PendingEditContext.Provider>,
        )
      })
    }
    await renderInspector()

    const blurSection = document.querySelector<HTMLElement>('[data-property-section="blur"]')
    expect(blurSection).not.toBeNull()
    // No inline blur-type dropdown before opening the popover
    expect(blurSection?.querySelector('[aria-label="模糊类型"]')).toBeNull()

    const trigger = blurSection?.querySelector<HTMLButtonElement>('button.blur-settings-trigger')
    expect(trigger).not.toBeNull()
    await act(async () => { trigger?.click() })

    const popover = blurSection?.querySelector<HTMLElement>('.blur-settings-popover')
    expect(popover).not.toBeNull()
    expect(popover?.hidden).toBe(false)

    // Header replaces static <strong> with interactive blur-type combobox
    const header = popover?.querySelector<HTMLElement>('.glass-settings-header')
    expect(header?.querySelector('strong')).toBeNull()
    const headerSelect = header?.querySelector<HTMLButtonElement>('button[role="combobox"][aria-label="模糊类型"]')
    expect(headerSelect).not.toBeNull()
    expect(headerSelect?.dataset.value).toBe('gaussian-blur')

    // Mode segmented control uses 3 compact icon-only buttons with accessible labels
    const modeButtons = [...(popover?.querySelectorAll<HTMLButtonElement>('.blur-settings-modes > button') ?? [])]
    expect(modeButtons).toHaveLength(3)
    expect(modeButtons.map(btn => btn.textContent?.trim())).toEqual(['', '', ''])
    expect(modeButtons.map(btn => btn.getAttribute('aria-label'))).toEqual(['均匀', '线性渐进', '径向渐进'])
    expect(modeButtons.every(btn => btn.querySelector('svg') !== null)).toBe(true)

    // Clicking linear mode icon switches to Sketch linear progressive blur
    await act(async () => { modeButtons[1].click() })
    await renderInspector()
    expect(editor.state.doc.nodes[rect.id].effects[0].gradientBlur?.sketch?.shape).toBe('linear')

    // Switching blur type from inside the popover header works without closing the popover
    const activeHeaderSelect = blurSection?.querySelector<HTMLButtonElement>('.blur-settings-popover .glass-settings-header button[role="combobox"][aria-label="模糊类型"]')
    await act(async () => { activeHeaderSelect?.click() })
    const bgOption = document.querySelector<HTMLButtonElement>('[role="listbox"][aria-label="模糊类型"] [role="option"][data-value="background-blur"]')
    expect(bgOption).not.toBeNull()
    await act(async () => { bgOption?.click() })
    await renderInspector()
    expect(editor.state.doc.nodes[rect.id].effects[0].kind).toBe('background-blur')
    expect(blurSection?.querySelector<HTMLElement>('.blur-settings-popover')?.hidden).toBe(false)
  })
})

describe('#8138 Sketch document color profile switcher & floating prototype popup parity', () => {
  test('default sRGB Sketch document exposes color profile selector and Assign/Convert radio sheet directly without forcing Wide Gamut / HDR first', async () => {
    interfacePreference.set({ uiMode: 'sketch', locale: 'zh-CN' })
    const doc = blank('Default sRGB')
    const rect = node('rectangle', 0, 0, 100, 100)
    rect.fills = [paint('#ff0000')]
    doc.nodes[rect.id] = rect
    doc.pages[0].children = [rect.id]
    expect(doc.colorManagement).toBeUndefined()

    const editor = trackEditor(doc)
    const owner = trackExportOwner(editor)

    await act(async () => {
      root?.render(<ColorPanel editor={editor} onClose={() => {}} exports={owner} initialTab="color" />)
    })

    // Default color space combobox is immediately available without clicking Enable Wide Gamut / HDR
    const spaceTrigger = document.body.querySelector<HTMLButtonElement>('button[role="combobox"][aria-label="默认颜色空间"]')
    expect(spaceTrigger).not.toBeNull()
    expect(spaceTrigger?.dataset.value).toBe('srgb')

    // Quick-switch or dropdown immediately reveals Assign / Convert radio sheet + Cancel + Apply Color Mode
    const quickSwitch = document.body.querySelector<HTMLButtonElement>('[data-testid="sketch-color-profile-quick-switch"]')
    expect(quickSwitch).not.toBeNull()
    await act(async () => { quickSwitch?.click() })

    const sheet = document.body.querySelector<HTMLElement>('.color-space-choice')
    expect(sheet).not.toBeNull()
    const assignRadio = sheet?.querySelector<HTMLInputElement>('input[type="radio"][value="assign"]')
    const convertRadio = sheet?.querySelector<HTMLInputElement>('input[type="radio"][value="convert"]')
    expect(assignRadio?.checked).toBe(true)
    expect(convertRadio?.checked).toBe(false)
    expect(convertRadio?.disabled).toBe(false)
    expect(sheet?.textContent).toContain('分配')
    expect(sheet?.textContent).toContain('转化')
    expect(sheet?.textContent).toContain('取消')
    expect(sheet?.textContent).toContain('应用颜色模式')

    // Choose Convert and apply Display P3 in one atomic undoable step
    await act(async () => { convertRadio?.click() })
    expect(convertRadio?.checked).toBe(true)
    const applyBtn = sheet?.querySelector<HTMLButtonElement>('[data-testid="sketch-apply-color-mode"]')
    await act(async () => { applyBtn?.click() })

    expect(editor.state.doc.colorManagement).toMatchObject({
      documentSpace: 'display-p3',
      compositingSpace: 'display-p3',
    })
    // Red #ff0000 converted from sRGB to Display P3 becomes a less saturated P3 hex value
    expect(editor.state.doc.nodes[rect.id].fills[0].color.toLowerCase()).not.toBe('#ff0000')

    // Single undo restores the unmanaged sRGB document and original hex fill
    await act(async () => { editor.undo() })
    expect(editor.state.doc.colorManagement).toBeUndefined()
    expect(editor.state.doc.nodes[rect.id].fills[0].color.toLowerCase()).toBe('#ff0000')
  })

  test('SketchPrototypePopup renders visible header title and interactive Target selector immediately on a selected Frame without prior interactions', async () => {
    interfacePreference.set({ uiMode: 'sketch', locale: 'zh-CN' })
    const doc = blank('Sketch Proto Popup')
    const home = node('frame', 0, 0, 320, 640); home.name = 'Home'
    const detail = node('frame', 400, 0, 320, 640); detail.name = 'Detail'
    doc.nodes[home.id] = home
    doc.nodes[detail.id] = detail
    doc.pages[0].children = [home.id, detail.id]
    const editor = trackEditor(doc)
    editor.select([home.id])

    await act(async () => {
      root?.render(<SketchPrototypePopup editor={editor} armed={false} english={false} preview={() => {}} close={() => {}} />)
    })

    const popup = document.querySelector<HTMLElement>('aside.sketch-prototype-popup')
    expect(popup).not.toBeNull()
    const header = popup?.querySelector<HTMLElement>(':scope > header')
    const title = header?.querySelector('strong')
    expect(title).not.toBeNull()
    expect(title?.textContent).toBe('原型设计')
    expect(header?.querySelector('button[aria-label="预览交互原型"]')).not.toBeNull()

    // Target selector is immediately visible and interactive for the selected frame
    const targetLabel = popup?.querySelector<HTMLElement>('label.sketch-prototype-target')
    expect(targetLabel).not.toBeNull()
    const targetSelect = targetLabel?.querySelector<HTMLButtonElement>('button[role="combobox"][aria-label="链接到"]')
    expect(targetSelect).not.toBeNull()

    // Linking directly from the exposed Target selector creates the click navigation interaction
    await act(async () => { targetSelect?.click() })
    const detailOption = document.querySelector<HTMLButtonElement>(`[role="listbox"][aria-label="链接到"] [role="option"][data-value="${detail.id}"]`)
    expect(detailOption).not.toBeNull()
    await act(async () => { detailOption?.click() })
    expect(editor.state.doc.prototype?.interactions[home.id]?.[0]?.actions[0]).toMatchObject({
      kind: 'navigate',
      target: detail.id,
    })

    // English title check
    interfacePreference.set({ uiMode: 'sketch', locale: 'en' })
    await act(async () => {
      root?.render(<SketchPrototypePopup editor={editor} armed={false} english preview={() => {}} close={() => {}} />)
    })
    expect(document.querySelector('aside.sketch-prototype-popup > header > strong')?.textContent).toBe('Prototyping')
  })
})
