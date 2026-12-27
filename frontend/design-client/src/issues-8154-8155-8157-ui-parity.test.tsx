// @vitest-environment jsdom
// Focused regression tests for #8154, #8155, and #8157 (real mounted React
// components + real Editor/WASM + PostCSS stylesheet checks; no browser/Electron
// GPU pixel claim).
import { readFileSync } from 'node:fs'
import { URL as FileURL } from 'node:url'
import { act, type ReactNode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import postcss from 'postcss'
import { Editor } from './engine'
import { blank, node } from './model'
import { interfacePreference } from './interface-preference'
import { shortcutPreference } from './shortcut-preference'
import { ShortcutReference } from './ShortcutReference'
import { closeShortcutReference, requestShortcutReference } from './shortcut-reference-session'
import { FigmaHelpMenu } from './FigmaHelpMenu'
import { FigmaMainMenu, FigmaMainMenuSections } from './FigmaMainMenuSections'
import { FigmaTitleMenu } from './FigmaTitleMenu'
import { workspaceLayoutHosts } from './WorkspaceLayoutHosts'
import { isPointInSubmenuTriangle } from './figma-submenu-aim'
import { SettingsDialog } from './SettingsDialog'
import { SketchCornerControls } from './SketchCornerControls'
import { PendingEditContext } from './pending-edit-context'
import { installTestGlobals } from './test-dom'
import type { ShortcutContext } from './shortcut-profiles'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const originalPlatform = Object.getOwnPropertyDescriptor(navigator, 'platform')
let roots: { root: Root; host: HTMLDivElement }[] = []
let editors: Editor[] = []

function makeEditor(doc = blank('UI Parity 1227')) {
  const editor = new Editor(doc)
  editors.push(editor)
  return editor
}

async function mount(element: ReactNode) {
  const host = document.createElement('div')
  document.body.append(host)
  const root = createRoot(host)
  roots.push({ root, host })
  await act(async () => { root.render(element) })
  return {
    host,
    rerender: (next: ReactNode) => act(async () => { root.render(next) }),
  }
}

beforeEach(() => {
  localStorage.clear()
  interfacePreference.reset()
  shortcutPreference.reset()
  closeShortcutReference(false)
})

afterEach(async () => {
  for (const item of roots.splice(0)) {
    await act(async () => item.root.unmount())
    item.host.remove()
  }
  for (const editor of editors.splice(0)) editor.dispose()
  closeShortcutReference(false)
  interfacePreference.reset()
  shortcutPreference.reset()
  document.body.replaceChildren()
  if (originalPlatform) Object.defineProperty(navigator, 'platform', originalPlatform)
  else Reflect.deleteProperty(navigator, 'platform')
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

describe('#8154: Figma 126 Help ? Menu, 14-Tab Dark Keyboard Shortcuts Drawer, & Sketch ? Isolation', () => {
  test('macOS Figma Design unlocks all 14 tabs, dark #1e1e1e bar styling, Slice=S, and hides FigJam sticky/code/comments tools', async () => {
    Object.defineProperty(navigator, 'platform', { configurable: true, value: 'MacIntel' })
    installTestGlobals({ coreDesktop: { version: 1, platform: 'darwin' } })
    interfacePreference.set({ uiMode: 'figma', locale: 'zh-CN' })

    await mount(<ShortcutReference />)
    await act(async () => { requestShortcutReference(document.body) })

    const panel = document.querySelector<HTMLElement>('.shortcut-reference')
    expect(panel).not.toBeNull()
    expect(panel?.getAttribute('data-figma-design')).toBe('true')
    expect(panel?.getAttribute('data-windows-design')).toBe('true')

    const tabs = [...(panel?.querySelectorAll<HTMLButtonElement>('[role="tab"]') ?? [])]
    expect(tabs.map(t => t.textContent)).toEqual([
      '常用', '工具', '视图', '缩放', '文本', '形状', '选择',
      '指针', '编辑', '变换', '排列', '组件', '文件', '布局',
    ])

    const toolsTab = tabs.find(t => t.textContent === '工具')
    expect(toolsTab).toBeTruthy()
    await act(async () => { toolsTab?.click() })
    expect(panel?.querySelector('[data-shortcut-command="set-tool-slice"] kbd')?.textContent).toBe('S')
    expect(panel?.querySelector('[data-shortcut-command="set-tool-sticky"]')).toBeNull()
    expect(panel?.querySelector('[data-shortcut-command="set-tool-code-block"]')).toBeNull()
    expect(panel?.querySelector('[data-shortcut-command="set-tool-comments"]')).toBeNull()

    const cursorTab = tabs.find(t => t.textContent === '指针')
    await act(async () => { cursorTab?.click() })
    expect(panel?.querySelector('[data-shortcut-command="deep-select"] kbd')?.textContent).toBe('⌘')

    // Verify dark #1e1e1e theme tokens in windows-chrome.css for macOS/Win/Linux Figma shortcut drawer.
    const css = postcss.parse(readFileSync(new FileURL('./windows-chrome.css', import.meta.url), 'utf8'))
    const darkRules: Record<string, string>[] = []
    css.walkRules(rule => {
      if (rule.selector.includes('.shortcut-reference:is([data-ui-mode="figma"]')) {
        darkRules.push(Object.fromEntries(rule.nodes
          .filter(n => n.type === 'decl')
          .map(d => [(d as postcss.Declaration).prop, (d as postcss.Declaration).value])))
      }
    })
    expect(darkRules.some(r => r.background === '#1e1e1e' && r.color === '#ffffff')).toBe(true)
    expect(darkRules.some(r => r.background === '#0d99ff')).toBe(true)
  })

  test('clicking .figma-help-trigger opens dark #1e1e1e help menu with local-only actions and layout/language routes', async () => {
    Object.defineProperty(navigator, 'platform', { configurable: true, value: 'MacIntel' })
    interfacePreference.set({ uiMode: 'figma', locale: 'zh-CN' })
    const openSettings = vi.fn()

    await mount(
      <>
        <FigmaHelpMenu locale="zh-CN" platform="mac" shortcutRefOpen={false} openSettings={openSettings} />
        <ShortcutReference />
      </>,
    )

    const trigger = document.querySelector<HTMLButtonElement>('[data-testid="figma-help-trigger"]')
    expect(trigger).not.toBeNull()
    await act(async () => { trigger?.click() })

    // Must open help menu first, NOT jump directly to ShortcutReference.
    expect(document.querySelector('.shortcut-reference')).toBeNull()
    const helpMenu = document.querySelector<HTMLElement>('[data-testid="figma-help-menu"]')
    expect(helpMenu).not.toBeNull()
    expect(helpMenu?.getAttribute('data-ui-mode')).toBe('figma')
    expect(helpMenu?.querySelector('a[href^="http"]')).toBeNull()

    const shortcutsItem = helpMenu?.querySelector<HTMLButtonElement>('[data-help-action="keyboard-shortcuts"]')
    expect(shortcutsItem?.textContent).toContain('键盘快捷键')
    expect(shortcutsItem?.querySelector('kbd')?.textContent).toBe('⌃⇧?')
    expect(helpMenu?.querySelector('[data-help-action="keyboard-layout"]')?.textContent).toContain('更改键盘布局')
    expect(helpMenu?.querySelector('[data-help-action="language"]')?.textContent).toContain('更改语言')
    expect(helpMenu?.querySelector('[data-help-action="preferences"]')?.textContent).toContain('偏好设置')

    // Change keyboard layout opens ShortcutReference directly on the Layout tab.
    await act(async () => { helpMenu?.querySelector<HTMLButtonElement>('[data-help-action="keyboard-layout"]')?.click() })
    expect(document.querySelector('[data-testid="figma-help-menu"]')).toBeNull()
    const ref = document.querySelector<HTMLElement>('.shortcut-reference')
    expect(ref).not.toBeNull()
    expect(ref?.querySelector('[data-testid="shortcut-reference-keyboard-layout"]')).not.toBeNull()
    await act(async () => { closeShortcutReference(false) })

    // Reopen help menu and switch interface language via language submenu.
    await act(async () => { trigger?.click() })
    const langTrigger = document.querySelector<HTMLButtonElement>('[data-help-action="language"]')
    await act(async () => { langTrigger?.click() })
    const langSubmenu = document.querySelector<HTMLElement>('[data-testid="figma-help-language-menu"]')
    expect(langSubmenu).not.toBeNull()
    await act(async () => { langSubmenu?.querySelector<HTMLButtonElement>('[data-help-locale="en"]')?.click() })
    expect(interfacePreference.getSnapshot().locale).toBe('en')

    // Reopen help menu and click Preferences.
    await act(async () => { trigger?.click() })
    await act(async () => { document.querySelector<HTMLButtonElement>('[data-help-action="preferences"]')?.click() })
    expect(openSettings).toHaveBeenCalledTimes(1)
  })

  test('App.tsx isolates floating help trigger to Figma mode and never renders sketch-help-trigger', () => {
    const appSource = readFileSync(new FileURL('./App.tsx', import.meta.url), 'utf8')
    expect(appSource).not.toContain('sketch-help-trigger')
    expect(appSource).toContain('<FigmaHelpMenu')
  })
})

describe('#8155: Figma 126 Main F ▾ Menu & Dark Document Title Menu Parity', () => {
  test('FigmaMainMenu uses dark #1e1e1e theme, zero <details> accordions, exact top-level order, lazy flyout submenus, and safe-triangle aim', async () => {
    interfacePreference.set({ uiMode: 'figma', locale: 'zh-CN' })
    const doc = blank('Main Menu 8155')
    const rect = node('rectangle', 0, 0, 100, 60)
    doc.nodes[rect.id] = rect
    doc.pages[0].children = [rect.id]
    const editor = makeEditor(doc)
    editor.select([rect.id])

    const anchor = document.createElement('button')
    anchor.type = 'button'
    anchor.setAttribute('aria-label', '文件菜单')
    document.body.append(anchor)

    const FigmaFileMenu = workspaceLayoutHosts.figma.FileMenu
    const ctx: ShortcutContext = { profile: 'figma-like', platform: 'mac', desktop: true, uiMode: 'figma' }
    const onHome = vi.fn()
    const onQuickActions = vi.fn()
    const onOpenPlugins = vi.fn()
    const openSettings = vi.fn()
    const openShortcuts = vi.fn()
    let closed = 0

    await mount(
      <FigmaFileMenu anchor={anchor} close={() => { closed += 1 }}>
        <FigmaMainMenu
          editor={editor}
          locale="zh-CN"
          shortcutContext={ctx}
          close={() => { closed += 1 }}
          onHome={onHome}
          onQuickActions={onQuickActions}
          onOpenPlugins={onOpenPlugins}
          pluginsDisabled={false}
          openSettings={openSettings}
          openShortcuts={openShortcuts}
          renderFileActions={() => (
            <>
              <button type="button" role="menuitem" data-menu-command="new-design">新建设计</button>
              <button type="button" role="menuitem" data-menu-command="export-copy">导出副本</button>
            </>
          )}
        />
      </FigmaFileMenu>,
    )

    const menu = document.querySelector<HTMLElement>('.figma-file-menu')
    expect(menu).not.toBeNull()
    expect(menu?.getAttribute('data-ui-mode')).toBe('figma')
    expect(menu?.querySelectorAll('details.figma-menu-group')).toHaveLength(0)

    const topButtons = [...(menu?.querySelectorAll<HTMLButtonElement>('button') ?? [])]
    expect(topButtons).toHaveLength(11)
    expect(topButtons.map(b => b.querySelector('span')?.textContent ?? b.textContent?.trim())).toEqual([
      '返回本机首页', '快速操作…',
      '文件', '编辑', '视图', '对象', '矢量', '文本', '排列',
      '插件', '偏好设置',
    ])
    // No duplicate top-level Settings button and no pre-mounted submenu buttons.
    expect(document.querySelector('[data-figma-submenu-panel]')).toBeNull()
    expect(document.querySelector('[data-menu-command="new-design"]')).toBeNull()

    // Clicking / ArrowRight on File trigger mounts only the File flyout submenu.
    const fileTrigger = menu?.querySelector<HTMLButtonElement>('[data-figma-submenu-trigger="file"]')
    await act(async () => { fileTrigger?.focus() })
    await act(async () => {
      fileTrigger?.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true, cancelable: true }))
    })
    expect(fileTrigger?.getAttribute('aria-expanded')).toBe('true')
    const filePanel = document.querySelector<HTMLElement>('[data-figma-submenu-panel="file"]')
    expect(filePanel).not.toBeNull()
    expect(filePanel?.getAttribute('data-ui-mode')).toBe('figma')
    expect(document.activeElement?.getAttribute('data-menu-command')).toBe('new-design')

    // ArrowLeft closes only the submenu and restores focus to the trigger.
    await act(async () => {
      (document.activeElement as HTMLElement).dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft', bubbles: true, cancelable: true }))
    })
    expect(document.querySelector('[data-figma-submenu-panel]')).toBeNull()
    expect(document.activeElement).toBe(fileTrigger)
    expect(closed).toBe(0)

    // Plugins submenu invokes local plugins manager.
    const pluginsTrigger = menu?.querySelector<HTMLButtonElement>('[data-figma-submenu-trigger="plugins"]')
    await act(async () => { pluginsTrigger?.click() })
    await act(async () => { document.querySelector<HTMLButtonElement>('[data-menu-command="open-plugins"]')?.click() })
    expect(onOpenPlugins).toHaveBeenCalledTimes(1)

    // Safe-triangle aiming geometry protects diagonal travel toward an open submenu.
    const subRect = { left: 240, right: 480, top: 80, bottom: 320 }
    expect(isPointInSubmenuTriangle({ x: 180, y: 155 }, { x: 120, y: 120 }, subRect)).toBe(true)
    expect(isPointInSubmenuTriangle({ x: 120, y: 180 }, { x: 120, y: 120 }, subRect)).toBe(false)
    expect(isPointInSubmenuTriangle({ x: 90, y: 130 }, { x: 120, y: 120 }, subRect)).toBe(false)

    // Standalone FigmaMainMenuSections also has zero <details> accordions and mounts 7 triggers initially.
    const standalone = await mount(
      <FigmaMainMenuSections editor={editor} locale="en" shortcutContext={ctx} close={() => {}} openSettings={() => {}} />,
    )
    expect(standalone.host.querySelectorAll('details.figma-menu-group')).toHaveLength(0)
    expect(standalone.host.querySelectorAll('[data-figma-submenu-trigger]')).toHaveLength(7)

    // Dark #1e1e1e & #0d99ff CSS rules exist in figma-editor-workspace.css.
    const workspaceCss = readFileSync(new FileURL('./figma-editor-workspace.css', import.meta.url), 'utf8')
    expect(workspaceCss).toContain('.file-menu.figma-file-menu')
    expect(workspaceCss).toContain('.file-menu[data-ui-mode="figma"]')
    expect(workspaceCss).toContain('background: #1e1e1e')
    expect(workspaceCss).toContain('background: #0d99ff')
  })

  test('FigmaTitleMenu opens compact dark document menu and switches local sRGB / Display P3 color profile', async () => {
    interfacePreference.set({ uiMode: 'figma', locale: 'zh-CN' })
    const doc = blank('Title Menu Doc')
    const editor = makeEditor(doc)
    const onShowHistory = vi.fn()
    const onOpenLibraries = vi.fn()
    const onExport = vi.fn()
    const onOpenColorSettings = vi.fn()
    const onDuplicate = vi.fn()
    const onRename = vi.fn()

    await mount(
      <FigmaTitleMenu
        editor={editor}
        locale="zh-CN"
        platform="mac"
        disabled={false}
        readOnly={false}
        canHistory
        canLibraries
        canDuplicate
        canRename
        onShowHistory={onShowHistory}
        onOpenLibraries={onOpenLibraries}
        onExport={onExport}
        onOpenColorSettings={onOpenColorSettings}
        onDuplicate={onDuplicate}
        onRename={onRename}
      />,
    )

    const trigger = document.querySelector<HTMLButtonElement>('[data-testid="figma-title-menu-trigger"]')
    expect(trigger).not.toBeNull()
    await act(async () => { trigger?.click() })

    const menu = document.querySelector<HTMLElement>('[data-testid="figma-title-menu"]')
    expect(menu).not.toBeNull()
    expect(menu?.getAttribute('data-ui-mode')).toBe('figma')
    expect(menu?.querySelector('[data-title-action="show-history"]')?.textContent).toContain('显示版本历史')
    expect(menu?.querySelector('[data-title-action="local-libraries"]')?.textContent).toContain('本地组件库')
    expect(menu?.querySelector('[data-title-action="export"] kbd')?.textContent).toBe('⇧⌘E')
    expect(menu?.querySelector('[data-title-action="color-profile"]')?.textContent).toContain('色彩配置')
    expect(menu?.querySelector('[data-title-action="duplicate"]')?.textContent).toContain('创建副本')
    expect(menu?.querySelector('[data-title-action="rename"]')?.textContent).toContain('重命名')

    // Switch color profile to Display P3 via submenu and verify real Editor document mutation.
    await act(async () => { menu?.querySelector<HTMLButtonElement>('[data-testid="figma-title-color-profile-trigger"]')?.click() })
    const colorMenu = document.querySelector<HTMLElement>('[data-testid="figma-title-color-profile-menu"]')
    expect(colorMenu).not.toBeNull()
    await act(async () => { colorMenu?.querySelector<HTMLButtonElement>('[data-color-profile="display-p3"]')?.click() })
    expect(editor.state.doc.colorManagement?.documentSpace).toBe('display-p3')
    expect(document.querySelector('[data-testid="figma-title-menu"]')).toBeNull()

    // Trigger export and rename actions cleanly.
    await act(async () => { trigger?.click() })
    await act(async () => { document.querySelector<HTMLButtonElement>('[data-title-action="export"]')?.click() })
    expect(onExport).toHaveBeenCalledTimes(1)

    await act(async () => { trigger?.click() })
    await act(async () => { document.querySelector<HTMLButtonElement>('[data-title-action="rename"]')?.click() })
    expect(onRename).toHaveBeenCalledTimes(1)
  })
})

describe('#8157: Sketch 2026 Preferences Window & Corners Inspector Parity', () => {
  test('SettingsDialog in Sketch mode renders 7 horizontal icon+label toolbar tabs and tucks engineering sections into Advanced drawer', async () => {
    interfacePreference.set({ uiMode: 'sketch', locale: 'zh-CN' })
    const editor = makeEditor()

    await mount(<SettingsDialog editor={editor} onClose={() => {}} />)

    const dialog = document.querySelector<HTMLElement>('.settings-dialog')
    expect(dialog?.getAttribute('data-ui-mode')).toBe('sketch')

    const tabs = [...(dialog?.querySelectorAll<HTMLButtonElement>('.settings-tabs [role="tab"]') ?? [])]
    expect(tabs.map(t => t.textContent?.trim())).toEqual([
      '通用', '画布', '图层', '组件库', '数据', '插件', '预设',
    ])
    expect(dialog?.querySelectorAll('.settings-tabs svg').length).toBe(7)

    // Secondary sections live outside the primary tablist inside the Advanced drawer.
    expect(document.querySelector('[data-testid="sketch-settings-advanced-drawer"]')).toBeNull()
    const advToggle = dialog?.querySelector<HTMLButtonElement>('[data-testid="sketch-settings-advanced-toggle"]')
    expect(advToggle).not.toBeNull()
    await act(async () => { advToggle?.click() })
    const drawer = document.querySelector<HTMLElement>('[data-testid="sketch-settings-advanced-drawer"]')
    expect(drawer).not.toBeNull()
    const advButtons = [...(drawer?.querySelectorAll<HTMLButtonElement>('button[data-sketch-advanced-section]') ?? [])]
    expect(advButtons.map(b => b.getAttribute('data-sketch-advanced-section'))).toEqual([
      'labs', 'accessibility', 'saving', 'agent', 'diagnostics',
    ])

    // Selecting Labs shows the Labs panel cleanly.
    await act(async () => { drawer?.querySelector<HTMLButtonElement>('[data-sketch-advanced-section="labs"]')?.click() })
    expect(document.querySelector<HTMLElement>('[data-testid="sketch-labs-settings-panel"]')?.hidden).toBe(false)

    // English locale aligns Sketch 2026 native tab titles.
    await act(async () => { interfacePreference.set({ locale: 'en' }) })
    const enTabs = [...(dialog?.querySelectorAll<HTMLButtonElement>('.settings-tabs [role="tab"]') ?? [])]
    expect(enTabs.map(t => t.textContent?.trim())).toEqual([
      'General', 'Canvas', 'Layers', 'Libraries', 'Data', 'Plugins', 'Presets',
    ])

    // Verify horizontal toolbar CSS rules exist in settings-dialog.css.
    const settingsCss = readFileSync(new FileURL('./settings-dialog.css', import.meta.url), 'utf8')
    expect(settingsCss).toContain('.settings-dialog[data-ui-mode="sketch"] .settings-tabs')
    expect(settingsCss).toContain('flex-direction: row')
  })

  test('SketchCornerControls removes the unconditional blue range slider while keeping compact style + radius row and per-corner controls', async () => {
    interfacePreference.set({ uiMode: 'sketch', locale: 'zh-CN' })
    const doc = blank('Corners 8157')
    const rect = node('rectangle', 0, 0, 120, 80)
    rect.radii = [8, 8, 8, 8]
    doc.nodes[rect.id] = rect
    doc.pages[0].children = [rect.id]
    const editor = makeEditor(doc)

    const { host } = await mount(
      <PendingEditContext.Provider value={editor}>
        <SketchCornerControls
          node={rect}
          unitScale={1}
          update={(fn, label) => { editor.updateProperties([rect.id], fn, label) }}
        />
      </PendingEditContext.Provider>,
    )

    expect(host.querySelector('.sketch-corner-slider')).toBeNull()
    expect(host.querySelector('input[type="range"]')).toBeNull()
    expect(host.querySelector('.sketch-corner-main [role="combobox"]')).not.toBeNull()
    expect(host.querySelector('.sketch-corner-main input')).not.toBeNull()
  })
})
