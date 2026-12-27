// @vitest-environment jsdom
// #8136 (Sketch 2026 layer tree context menu parity) &
// #8153 (Figma 126 + Sketch 2026 empty-canvas context menu parity).
// jsdom component/model verification only (not real-GPU Electron pixels).
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { CanvasContextMenu } from './CanvasContextMenu'
import { canvasContextItems } from './canvas-menu-model'
import { closeCommandSearch, commandSearchSnapshot } from './command-search-session'
import { Editor } from './engine'
import { resetFigmaDevMode, setFigmaDevMode } from './figma-dev-mode'
import { interfacePreference } from './interface-preference'
import { blank, defaultLayout, node, uid } from './model'
import { shortcutPreference } from './shortcut-preference'
import { emptySystem } from './design-system'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let root: Root | undefined
let host: HTMLDivElement | undefined
const editors: Editor[] = []

function track(editor: Editor) {
  editors.push(editor)
  return editor
}

function topMenu(): HTMLElement {
  const menu = document.querySelector<HTMLElement>('[role="menu"].canvas-context-menu:not(.canvas-context-submenu)')
  expect(menu).not.toBeNull()
  return menu as HTMLElement
}

function menuButtons(menu: HTMLElement): HTMLButtonElement[] {
  return [...menu.querySelectorAll<HTMLButtonElement>('button[role^="menuitem"]')]
}

function rowLabel(button: HTMLButtonElement): string {
  return (button.querySelector('.context-label')?.textContent ?? button.textContent ?? '').trim()
}

let hadCoreDesktop = false
let previousCoreDesktop: unknown

beforeEach(() => {
  Object.defineProperty(navigator, 'platform', { configurable: true, value: 'MacIntel' })
  hadCoreDesktop = Object.prototype.hasOwnProperty.call(window, 'coreDesktop')
  previousCoreDesktop = (window as unknown as Record<string, unknown>).coreDesktop
  Object.defineProperty(window, 'coreDesktop', {
    configurable: true,
    value: { version: 1, platform: 'darwin', renderPolicy: { cpuOnly: true } },
  })
  Element.prototype.scrollTo = () => {}
  shortcutPreference.reset()
  interfacePreference.reset()
  resetFigmaDevMode()
  closeCommandSearch()
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
})

afterEach(async () => {
  await act(async () => { root?.unmount() })
  root = undefined
  host?.remove()
  host = undefined
  while (editors.length) editors.pop()?.dispose()
  if (hadCoreDesktop) {
    Object.defineProperty(window, 'coreDesktop', { configurable: true, value: previousCoreDesktop })
  } else {
    delete (window as unknown as Record<string, unknown>).coreDesktop
  }
  closeCommandSearch()
  resetFigmaDevMode()
  shortcutPreference.reset()
  interfacePreference.reset()
  vi.restoreAllMocks()
})

describe('#8136 Sketch 2026 layer tree context menu parity', () => {
  function artboardWithRectFixture() {
    const doc = blank('Sketch Layer Tree')
    const frame = node('frame', 20, 20, 320, 240)
    frame.name = 'Artboard'
    const rect = node('rectangle', 40, 40, 120, 80)
    rect.name = 'Card'
    frame.children = [rect.id]
    doc.nodes = { [frame.id]: frame, [rect.id]: rect }
    doc.pages[0].children = [frame.id]
    const editor = track(new Editor(doc))
    editor.select([rect.id])
    return { editor, frame, rect }
  }

  test('places Replace Layer Style first, merges clipboard to 4 rows, folds AI into More, uses Stack ⌘L, adds leading icons, and keeps compact height', async () => {
    interfacePreference.set({ locale: 'zh-CN', uiMode: 'sketch' })
    const { editor } = artboardWithRectFixture()

    await act(async () => {
      root?.render(
        <CanvasContextMenu
          editor={editor}
          x={40}
          y={40}
          worldPoint={{ x: 60, y: 60 }}
          origin="layers"
          onClose={() => {}}
          onCollapseLayers={() => {}}
          onExpandAllLayers={() => {}}
          onCollapseOtherLayers={() => {}}
        />,
      )
    })

    const menu = topMenu()
    const buttons = menuButtons(menu)
    const labels = buttons.map(rowLabel)

    // 1. Top row is Replace Layer Style… ⌥⌘R (never hijacked by AI tri-pack).
    expect(buttons[0].dataset.menuCommand).toBe('sketch-replace-layer-style')
    expect(labels[0]).toBe('替换图层样式…')
    expect(buttons[0].querySelector('kbd')?.textContent).toBe('⌥⌘R')
    expect(menu.querySelectorAll('[data-menu-command^="ai-"]')).toHaveLength(0)

    // 2. Clipboard block is strictly the compact 4-row Sketch structure: Cut, Copy >, Paste >, Duplicate.
    expect(buttons[1].dataset.menuCommand).toBe('cut')
    expect(buttons[1].querySelector('kbd')?.textContent).toBe('⌘X')
    expect(buttons[2].dataset.menuGroup).toBe('copy')
    expect(labels[2]).toBe('拷贝')
    expect(buttons[3].dataset.menuGroup).toBe('paste')
    expect(labels[3]).toBe('粘贴')
    expect(buttons[4].dataset.menuCommand).toBe('duplicate')
    expect(buttons[4].querySelector('kbd')?.textContent).toBe('⌘D')

    // No dual-track clipboard duplication on the primary menu.
    expect(menu.querySelector('[data-menu-command="copy"]')).toBeNull()
    expect(menu.querySelector('[data-menu-command="paste"]')).toBeNull()
    expect(labels).not.toContain('拷贝为')
    expect(labels).not.toContain('粘贴选项')

    // 3. Copy > and Paste > submenus lead with primary Copy ⌘C / Paste ⌘V plus special formats.
    await act(async () => { buttons[2].click() })
    const copySub = document.querySelector<HTMLElement>('.canvas-context-submenu')
    expect(copySub).not.toBeNull()
    const copySubBtns = menuButtons(copySub as HTMLElement)
    expect(copySubBtns[0].dataset.menuCommand).toBe('copy')
    expect(copySubBtns[0].querySelector('kbd')?.textContent).toBe('⌘C')
    expect(copySub?.querySelector('[data-menu-command="sketch-copy-css"]')).not.toBeNull()
    expect(copySub?.querySelector('[data-menu-command="copy-as-svg"]')).not.toBeNull()

    await act(async () => { buttons[3].click() })
    const pasteSub = document.querySelector<HTMLElement>('.canvas-context-submenu')
    expect(pasteSub).not.toBeNull()
    const pasteSubBtns = menuButtons(pasteSub as HTMLElement)
    expect(pasteSubBtns[0].dataset.menuCommand).toBe('paste')
    expect(pasteSubBtns[0].querySelector('kbd')?.textContent).toBe('⌘V')
    expect(pasteSub?.querySelector('[data-menu-command="paste-in-place"]')).not.toBeNull()
    expect(pasteSub?.querySelector('[data-menu-command="paste-properties"]')).not.toBeNull()

    // 4. Arrange & Stack block uses native concise "层叠 ⌘L" (never "添加层叠布局").
    const stackBtn = menu.querySelector<HTMLButtonElement>('[data-menu-command="auto-layout"]')
    expect(stackBtn).not.toBeNull()
    expect(rowLabel(stackBtn as HTMLButtonElement)).toBe('层叠')
    expect(stackBtn?.querySelector('kbd')?.textContent).toBe('⌘L')
    expect(labels).not.toContain('添加层叠布局')

    // 5. Properties block keeps Rename, Lock, Hide.
    expect(menu.querySelector('[data-menu-command="rename"] kbd')?.textContent).toBe('⌘R')
    expect(menu.querySelector('[data-menu-command="lock-selection"] kbd')?.textContent).toBe('⇧⌘L')
    expect(menu.querySelector('[data-menu-command="hide-selection"] kbd')?.textContent).toBe('⇧⌘H')

    // 6. Every top-level Sketch menu row carries a uniform macOS SF-symbol leading icon.
    const leadingIcons = menu.querySelectorAll('button[role^="menuitem"] > svg.context-menu-icon')
    expect(leadingIcons).toHaveLength(buttons.length)

    // 7. Compact height well under 25 rows and well under 900px viewport (no bottom overflow).
    const separators = menu.querySelectorAll('[role="separator"]').length
    const estimatedPx = buttons.length * 23 + separators * 9 + 12
    expect(buttons.length).toBeLessThan(25)
    expect(estimatedPx).toBeLessThan(650)

    // 8. AI actions and secondary tree actions remain reachable inside More >.
    const moreBtn = menu.querySelector<HTMLButtonElement>('[data-menu-group="more"]')
    expect(moreBtn).not.toBeNull()
    await act(async () => { moreBtn?.click() })
    const moreSub = document.querySelector<HTMLElement>('.canvas-context-submenu')
    expect(moreSub?.querySelector('[data-menu-command="ai-open-assistant"]')).not.toBeNull()
    expect(moreSub?.querySelector('[data-menu-command="ai-annotation-queue"]')).not.toBeNull()
    expect(moreSub?.querySelector('[data-menu-command="ai-rename-layers"]')).not.toBeNull()
    expect(moreSub?.querySelector('[data-menu-command="expand-all-layers"]')).not.toBeNull()
    expect(moreSub?.querySelector('[data-menu-command="collapse-other-layers"]')).not.toBeNull()
  })

  test('localizes Sketch layer menu cleanly to English, shows Ignore Stack inside stacks, and gates readOnly/locked states', async () => {
    interfacePreference.set({ locale: 'en', uiMode: 'sketch' })
    const { editor, frame, rect } = artboardWithRectFixture()
    editor.update([frame.id], target => {
      target.layout = { ...defaultLayout(), mode: 'vertical', gap: 8 }
    }, 'Enable stack')
    editor.select([rect.id])

    await act(async () => {
      root?.render(
        <CanvasContextMenu
          editor={editor}
          x={40}
          y={40}
          worldPoint={{ x: 60, y: 60 }}
          origin="layers"
          onClose={() => {}}
        />,
      )
    })

    const menu = topMenu()
    const buttons = menuButtons(menu)
    expect(rowLabel(buttons[0])).toBe('Replace Layer Style…')
    expect(buttons[0].querySelector('kbd')?.textContent).toBe('⌥⌘R')
    expect(rowLabel(buttons[2])).toBe('Copy')
    expect(rowLabel(buttons[3])).toBe('Paste')
    expect(rowLabel(menu.querySelector<HTMLButtonElement>('[data-menu-command="auto-layout"]') as HTMLButtonElement)).toBe('Stack')
    expect(menu.querySelector('[data-menu-command="sketch-ignore-stack"]')).not.toBeNull()
    expect(menu.textContent).not.toMatch(/[\u4e00-\u9fff]/)

    // Read-only editor disables write actions including Replace Layer Style and Stack.
    await act(async () => { editor.setMutationRestriction('Read only', 'file-readonly') })
    for (const cmd of ['sketch-replace-layer-style', 'cut', 'duplicate', 'auto-layout', 'rename', 'delete']) {
      expect(menu.querySelector<HTMLButtonElement>(`[data-menu-command="${cmd}"]`)?.disabled, cmd).toBe(true)
    }

    // Figma negative control: no Sketch leading icons leak into Figma mode.
    await act(async () => {
      editor.setMutationRestriction(undefined)
      interfacePreference.set({ locale: 'zh-CN', uiMode: 'figma' })
    })
    await act(async () => {
      root?.render(
        <CanvasContextMenu
          editor={editor}
          x={40}
          y={40}
          worldPoint={{ x: 60, y: 60 }}
          origin="layers"
          onClose={() => {}}
        />,
      )
    })
    expect(topMenu().querySelectorAll('svg.context-menu-icon')).toHaveLength(0)
  })
})

describe('#8153 Dual-layout empty canvas context menu parity', () => {
  test('Figma empty canvas converges to 3 local groups (Paste here | Show/Hide UI ⌘\\ | Actions… ⌘K, Plugins >) with zero cloud/view-wall bloat', async () => {
    interfacePreference.set({ locale: 'zh-CN', uiMode: 'figma' })
    const doc = blank('Figma Empty')
    const rect = node('rectangle', 20, 20, 80, 60)
    doc.nodes[rect.id] = rect
    doc.pages[0].children = [rect.id]
    const editor = track(new Editor(doc))
    editor.clearSelection()

    const onToggleUi = vi.fn()
    const onClose = vi.fn()
    await act(async () => {
      root?.render(
        <CanvasContextMenu
          editor={editor}
          x={120}
          y={120}
          worldPoint={{ x: 100, y: 100 }}
          origin="empty-canvas"
          onToggleUi={onToggleUi}
          onClose={onClose}
        />,
      )
    })

    const menu = topMenu()
    const buttons = menuButtons(menu)
    expect(buttons).toHaveLength(4)
    expect(menu.querySelectorAll('[role="separator"]')).toHaveLength(2)
    expect(menu.querySelectorAll('svg.context-menu-icon')).toHaveLength(0)

    expect(buttons[0].dataset.menuCommand).toBe('paste-here')
    expect(rowLabel(buttons[0])).toBe('粘贴到此处')

    expect(buttons[1].dataset.menuCommand).toBe('toggle-ui')
    expect(rowLabel(buttons[1])).toBe('显示/隐藏界面')
    expect(buttons[1].querySelector('kbd')?.textContent).toBe('⌘\\')

    expect(buttons[2].dataset.menuCommand).toBe('open-command-search')
    expect(rowLabel(buttons[2])).toBe('快速操作…')
    expect(buttons[2].querySelector('kbd')?.textContent).toBe('⌘K')

    expect(buttons[3].dataset.menuGroup).toBe('plugins')
    expect(rowLabel(buttons[3])).toBe('插件')

    // Strictly local desktop: no flat view-toggle wall, no cloud comments, no widgets, no cursor chat.
    for (const forbidden of [
      'select-all', 'check-designs', 'toggle-rulers', 'toggle-layout-grids',
      'toggle-pixel-grid', 'toggle-outlines', 'toggle-pixel-snapping',
      'figma-show-comments', 'zoom-fit', 'zoom-100',
    ]) {
      expect(menu.querySelector(`[data-menu-command="${forbidden}"]`), forbidden).toBeNull()
    }
    expect(menu.querySelector('[data-menu-group="widgets"]')).toBeNull()
    expect(menu.textContent).not.toContain('小组件')
    expect(menu.textContent).not.toContain('评论')

    // Clicking Show/Hide UI and Quick Actions work without mutating document.
    const beforeDoc = editor.state.doc
    await act(async () => { buttons[1].click() })
    expect(onToggleUi).toHaveBeenCalledTimes(1)
    expect(onClose).toHaveBeenCalledTimes(1)

    await act(async () => { buttons[2].click() })
    expect(commandSearchSnapshot()).toBe(1)
    expect(editor.state.doc).toBe(beforeDoc)
    expect(editor.canUndo).toBe(false)

    // English labels + read-only / protected page / Dev Mode write gating on paste-here.
    await act(async () => {
      interfacePreference.set({ locale: 'en', uiMode: 'figma' })
      setFigmaDevMode(true)
    })
    await act(async () => {
      root?.render(
        <CanvasContextMenu
          editor={editor}
          x={120}
          y={120}
          worldPoint={{ x: 100, y: 100 }}
          origin="empty-canvas"
          onToggleUi={onToggleUi}
          onClose={onClose}
        />,
      )
    })
    const enButtons = menuButtons(topMenu())
    expect(enButtons.map(rowLabel)).toEqual(['Paste here', 'Show/Hide UI', 'Actions…', 'Plugins'])
    expect(enButtons[0].disabled).toBe(true)
    expect(enButtons[1].disabled).toBe(false)
    expect(enButtons[2].disabled).toBe(false)
    expect(enButtons[1].querySelector('kbd')?.textContent).toBe('⌘\\')
    expect(enButtons[2].querySelector('kbd')?.textContent).toBe('⌘K')
  })

  test('Sketch empty canvas aligns to native 5 rows (Paste ⌘V, Select All ⌘A | Zoom: Actual Size ⌘0, Fit Canvas ⌘1 | View >) with leading icons and no Data/insert/command-bar bloat', async () => {
    interfacePreference.set({ locale: 'zh-CN', uiMode: 'sketch' })
    const doc = blank('Sketch Empty')
    const rect = node('rectangle', 20, 20, 80, 60)
    doc.nodes[rect.id] = rect
    doc.pages[0].children = [rect.id]
    const editor = track(new Editor(doc))
    editor.clearSelection()

    await act(async () => {
      root?.render(
        <CanvasContextMenu
          editor={editor}
          x={120}
          y={120}
          worldPoint={{ x: 100, y: 100 }}
          origin="empty-canvas"
          onToggleUi={() => {}}
          onClose={() => {}}
        />,
      )
    })

    const menu = topMenu()
    const buttons = menuButtons(menu)
    expect(buttons).toHaveLength(5)
    expect(menu.querySelectorAll('[role="separator"]')).toHaveLength(2)

    // Zoom section heading sits directly above Actual Size and Fit Canvas.
    const zoomHeading = menu.querySelector<HTMLElement>('[data-menu-section="zoom"]')
    expect(zoomHeading).not.toBeNull()
    expect(zoomHeading?.getAttribute('role')).toBe('presentation')
    expect(zoomHeading?.textContent).toBe('缩放')

    // Exact 5 rows, labels, and Mac shortcuts.
    expect(buttons[0].dataset.menuCommand).toBe('paste-here')
    expect(rowLabel(buttons[0])).toBe('粘贴')
    expect(buttons[0].querySelector('kbd')?.textContent).toBe('⌘V')

    expect(buttons[1].dataset.menuCommand).toBe('select-all')
    expect(rowLabel(buttons[1])).toBe('选择全部')
    expect(buttons[1].querySelector('kbd')?.textContent).toBe('⌘A')

    expect(buttons[2].dataset.menuCommand).toBe('zoom-100')
    expect(rowLabel(buttons[2])).toBe('实际尺寸')
    expect(buttons[2].querySelector('kbd')?.textContent).toBe('⌘0')

    expect(buttons[3].dataset.menuCommand).toBe('zoom-fit')
    expect(rowLabel(buttons[3])).toBe('适应画布')
    expect(buttons[3].querySelector('kbd')?.textContent).toBe('⌘1')

    expect(buttons[4].dataset.menuGroup).toBe('view')
    expect(rowLabel(buttons[4])).toBe('查看')

    // Every top-level Sketch empty-canvas row has a leading SF-symbol icon.
    expect(menu.querySelectorAll('button[role^="menuitem"] > svg.context-menu-icon')).toHaveLength(5)

    // Removed non-native Data >, insert tools, and Command Bar….
    expect(menu.querySelector('[data-menu-group="data"]')).toBeNull()
    for (const removed of ['set-tool-frame', 'set-tool-rectangle', 'set-tool-ellipse', 'set-tool-text']) {
      expect(menu.querySelector(`[data-menu-command="${removed}"]`), removed).toBeNull()
    }
    expect(menu.textContent).not.toContain('命令栏')
    expect(menu.textContent).not.toContain('插入画框')

    // View > submenu remains intact and interactive.
    await act(async () => { buttons[4].click() })
    const viewSub = document.querySelector<HTMLElement>('.canvas-context-submenu')
    expect(viewSub).not.toBeNull()
    expect([...(viewSub?.querySelectorAll('[role="menuitemcheckbox"]') ?? [])].map(el => el.getAttribute('aria-label')))
      .toEqual(['显示标尺', '网格', '布局', '显示界面'])

    // English labels + protected page write-gating on paste-here.
    const extPageId = uid()
    const extNode = node('rectangle', 0, 0, 50, 50)
    editor.change('Add protected library page', draft => {
      draft.schemaVersion = 4
      draft.nodes[extNode.id] = extNode
      draft.pages.push({ id: extPageId, name: 'External Kit', background: '#ffffff', children: [extNode.id] })
      draft.designSystem = {
        ...emptySystem(),
        libraries: {
          ext: { name: 'External Kit', version: 1, digest: 'abc', componentIds: [], nodeMap: {}, pageId: extPageId },
        },
      }
    })
    await act(async () => {
      interfacePreference.set({ locale: 'en', uiMode: 'sketch' })
      editor.set({ page: extPageId, selection: [] })
    })
    const sketchModel = canvasContextItems(
      editor,
      { profile: 'sketch-like', platform: 'mac', desktop: true, uiMode: 'sketch' },
      'sketch',
      'empty-canvas',
    )
    expect(sketchModel.find(item => item.command === 'paste-here')?.disabled).toBe(true)
    expect(sketchModel.find(item => item.command === 'select-all')?.disabled).toBe(false)

    await act(async () => {
      root?.render(
        <CanvasContextMenu
          editor={editor}
          x={120}
          y={120}
          worldPoint={{ x: 100, y: 100 }}
          origin="empty-canvas"
          onToggleUi={() => {}}
          onClose={() => {}}
        />,
      )
    })
    const enMenu = topMenu()
    expect(enMenu.querySelector('[data-menu-section="zoom"]')?.textContent).toBe('Zoom')
    expect(menuButtons(enMenu).map(rowLabel)).toEqual(['Paste', 'Select All', 'Actual Size', 'Fit Canvas', 'View'])
    expect(menuButtons(enMenu)[0].disabled).toBe(true)
    expect(menuButtons(enMenu)[1].disabled).toBe(false)
  })
})
