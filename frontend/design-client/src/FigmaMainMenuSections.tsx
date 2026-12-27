import { useCallback, useContext, useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore, type MouseEvent as ReactMouseEvent, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { Check, ChevronRight, FolderOpen, Search } from 'lucide-react'
import { dispatchEditorCommand, type EditorCommand } from './editor-commands'
import { useEditorReadOnly } from './editor-selectors'
import { isChromeCommand, runChromeCommand } from './chrome-commands'
import { canvasMenuItems, lockedSelectionIds } from './canvas-menu-model'
import { selectionCommandAdmission } from './commands/selection-command'
import { interfacePreference, useInterfacePreferences, type InterfaceLocale } from './interface-preference'
import { canReverseSelectionPath } from './sketch-path-commands'
import type { Editor } from './engine'
import { requestLayerFind, requestLayerFindStep } from './layer-find-session'
import { setFigmaDevMode, useFigmaDevMode } from './figma-dev-mode'
import { fileMenuText } from './file-menu-messages'
import { commitPendingEdits } from './pending-edits'
import { formatShortcutCombo, shortcutLabels, type ShortcutContext } from './shortcut-profiles'
import { multiEditVariantsStatus } from './multi-edit-variants'
import { requestOpenPanel } from './command-search-copy'
import { requestSettingsSection } from './settings-section'
import { FIGMA_PREFERENCE_ITEMS, figmaPreferenceMeta } from './figma-preferences'
import { FIGMA_MAIN_MENU_SECTIONS, type FigmaMainMenuCommand } from './figma-main-menu-catalog'
import { guidesLockedPreference } from './guides-preferences'
import { realPages } from './fig-document'
import { createProtectedNodeScope, isProtectedPage, protectedNodeReason } from './protected-node'
import { componentSourceId } from './component-navigation'
import {
  canConvertSlotToFrame,
  canConvertToSlot,
  canResetSlot,
  canWrapInNewSlot,
} from './component-slot-commands'
import {
  canDeleteContents,
  canPushChangesToMainComponent,
  canRemoveAllAutoLayout,
  canRestoreMainComponent,
  canSuggestAutoLayout,
} from './figma-object-commands'
import { computeSubmenuPosition, isPointInSubmenuTriangle, type SubmenuPoint } from './figma-submenu-aim'
import { FileMenuLayerContext } from './WorkspaceLayoutHosts'
import { modalTabStops } from './modal-keyboard'

const PREFS_COPY = {
  en: {
    backToHome: 'Back to local home',
    quickActions: 'Quick actions…',
    file: 'File',
    plugins: 'Plugins',
    managePlugins: 'Manage local plugins…',
    runLastPlugin: 'Run last plugin',
    preferences: 'Preferences',
    openSettings: 'Preferences…',
    help: 'Help & shortcuts',
    keyboardShortcuts: 'Keyboard shortcuts…',
  },
  'zh-CN': {
    backToHome: '返回本机首页',
    quickActions: '快速操作…',
    file: '文件',
    plugins: '插件',
    managePlugins: '管理本地插件…',
    runLastPlugin: '运行上一个插件',
    preferences: '偏好设置',
    openSettings: '偏好设置…',
    help: '帮助与快捷键',
    keyboardShortcuts: '键盘快捷键…',
  },
} as const

export const figmaFileSectionLabel = (locale: InterfaceLocale) => PREFS_COPY[locale].file

const SUBMENU_AIM_DELAY_MS = 220

const TEXT_MUTATE_COMMANDS = new Set<string>([
  'text-bold', 'text-italic', 'text-underline', 'text-strikethrough', 'text-create-link',
  'text-list-none', 'text-bullet-list', 'text-numbered-list',
  'text-align-left', 'text-align-center', 'text-align-right', 'text-align-justify',
  'text-align-top', 'text-align-middle', 'text-align-bottom',
  'text-case-none', 'text-case-upper', 'text-case-lower',
  'increase-font-size', 'decrease-font-size', 'increase-font-weight', 'decrease-font-weight',
  'increase-line-height', 'decrease-line-height', 'text-kern-default',
  'increase-letter-spacing', 'decrease-letter-spacing',
  'increase-text-indentation', 'decrease-text-indentation',
  'text-direction-ltr', 'text-direction-rtl', 'toggle-text-direction',
])

const VIEW_ALWAYS_ENABLED = new Set<string>([
  'toggle-pixel-grid', 'toggle-layout-grids', 'toggle-rulers', 'toggle-lock-guides', 'reset-ruler-origin',
  'toggle-outlines', 'toggle-outline-hidden-layers', 'toggle-outline-object-bounds',
  'toggle-mask-outlines', 'toggle-frame-outlines', 'toggle-show-slices',
  'figma-show-comments', 'figma-show-annotations', 'toggle-property-labels', 'toggle-pixel-preview',
  'toggle-minimize-left-nav', 'show-layers-panel', 'show-assets-panel', 'show-design-panel',
  'show-prototype-panel', 'toggle-variables-panel', 'toggle-left-sidebar', 'toggle-right-inspector',
  'toggle-overview', 'toggle-ui', 'minimize-ui', 'toggle-dev-mode', 'toggle-memory-usage',
  'zoom-in', 'zoom-out', 'zoom-100', 'open-layer-find', 'find-next', 'find-previous',
  'toggle-spell-check', 'accessibility-settings',
])

const COPY_SELECTION_COMMANDS = new Set<string>([
  'copy', 'copy-properties', 'copy-as-css', 'copy-as-css-all', 'copy-as-svg', 'copy-as-animated-svg',
  'copy-as-png', 'copy-as-text', 'select-none', 'select-inverse', 'select-matching',
  'select-children', 'select-parent', 'select-properties', 'select-fill', 'select-stroke',
  'select-effect', 'select-text', 'select-font', 'select-instance', 'select-variant',
])

const MUTATE_SELECTION_COMMANDS = new Set<string>([
  'cut', 'rename', 'set-default-properties', 'section-selection', 'convert-section', 'convert-frame',
  'fit-frame-content', 'figma-width-hug', 'figma-width-fill', 'figma-height-hug', 'figma-height-fill',
  'toggle-aspect-ratio-lock', 'combine-variants', 'detach-instance', 'go-to-main-component', 'reset-instance',
  'hide-other-layers', 'rotate-180', 'rotate-90-left', 'rotate-90-right', 'resize-to-original-size',
  'flatten-to-bitmap', 'boolean-union', 'boolean-subtract', 'boolean-intersect', 'boolean-exclude',
  'remove-fill', 'remove-stroke', 'swap-fills-and-strokes', 'remove-prototype-links',
  'round-to-pixel', 'align-left', 'align-horizontal-center', 'align-right', 'align-top',
  'align-vertical-center', 'align-bottom', 'tidy-up', 'pack-horizontal', 'pack-vertical',
  'distribute-horizontal', 'distribute-vertical', 'distribute-left', 'distribute-horizontal-centers',
  'distribute-right', 'distribute-top', 'distribute-vertical-centers', 'distribute-bottom',
  'join-paths', 'smooth-join', 'delete-and-heal', 'split-vector', 'close-path', 'simplify-vector', 'offset-vector',
])

const MULTI_SELECTION_COMMANDS = new Set<string>([
  'combine-variants', 'boolean-union', 'boolean-subtract', 'boolean-intersect', 'boolean-exclude',
  'tidy-up', 'pack-horizontal', 'pack-vertical',
  'distribute-horizontal', 'distribute-vertical', 'distribute-left', 'distribute-horizontal-centers',
  'distribute-right', 'distribute-top', 'distribute-vertical-centers', 'distribute-bottom',
])

type SubmenuSectionId = 'file' | 'edit' | 'view' | 'object' | 'vector' | 'text' | 'arrange' | 'plugins' | 'preferences'

type FigmaMainMenuSharedProps = {
  editor: Editor
  locale: InterfaceLocale
  shortcutContext: ShortcutContext
  close: () => void
  openSettings: () => void
  openShortcuts?: () => void
}

type FigmaMainMenuFullProps = FigmaMainMenuSharedProps & {
  onHome: () => void
  onQuickActions: () => void
  onOpenPlugins: () => void
  pluginsDisabled: boolean
  renderFileActions: () => ReactNode
}

function FigmaMenuBody({
  editor,
  locale,
  shortcutContext,
  close,
  openSettings,
  openShortcuts,
  fullMenu,
}: FigmaMainMenuSharedProps & {
  fullMenu?: Omit<FigmaMainMenuFullProps, keyof FigmaMainMenuSharedProps>
}) {
  const copy = PREFS_COPY[locale]
  const layerCtx = useContext(FileMenuLayerContext)
  const layerEl = layerCtx?.layer ?? null
  const state = useSyncExternalStore(editor.subscribe, editor.snapshot)
  const prefs = useInterfacePreferences()
  const guidesLocked = useSyncExternalStore(guidesLockedPreference.subscribe, guidesLockedPreference.getSnapshot)
  const figmaDev = useFigmaDevMode()
  const editorReadOnly = useEditorReadOnly(editor)
  const readOnly = editorReadOnly || (prefs.uiMode === 'figma' && figmaDev)
  const doc = state.doc
  const selection = state.selection
  const nodes = selection.map(id => doc.nodes[id]).filter(Boolean)
  const page = doc.pages.find(item => item.id === state.page)
  const pages = realPages(doc)
  const pageIndex = pages.findIndex(item => item.id === state.page)
  const hasFrame = !!page?.children.some(id => {
    const item = doc.nodes[id]
    return !!item?.visible && (item.kind === 'frame' || item.kind === 'section')
  })
  const blocked = state.busy || editor.interactionActive
  const parents = editor.parentMap(doc)
  const protectedPage = isProtectedPage(doc, state.page)
  const protectedScope = createProtectedNodeScope(doc, parents)
  const hasProtectedSelection = selection.some(id => protectedNodeReason(doc, id, protectedScope) !== null)
  const canMutatePage = !blocked && !readOnly && !protectedPage
  const mutable = canMutatePage && nodes.length > 0 && lockedSelectionIds(editor).length === 0 && !hasProtectedSelection
  const menu = new Map(canvasMenuItems(editor, shortcutContext).map(item => [item.command, item]))
  const autoLayoutActive = menu.has('remove-auto-layout')

  const [activeSection, setActiveSection] = useState<SubmenuSectionId | null>(null)
  const [focusSeq, setFocusSeq] = useState(0)
  const [submenuPos, setSubmenuPos] = useState<{ left: number; top: number; maxHeight: number } | null>(null)
  const triggerRefs = useRef<Partial<Record<SubmenuSectionId, HTMLButtonElement | null>>>({})
  const submenuRef = useRef<HTMLDivElement | null>(null)
  const lastPointerRef = useRef<SubmenuPoint | null>(null)
  const aimTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const pendingFocusFirstRef = useRef(false)

  const clearAimTimer = useCallback(() => {
    if (aimTimerRef.current !== null) {
      clearTimeout(aimTimerRef.current)
      aimTimerRef.current = null
    }
  }, [])

  useEffect(() => clearAimTimer, [clearAimTimer])

  const openSectionNow = useCallback((id: SubmenuSectionId | null, focusFirst = false) => {
    clearAimTimer()
    pendingFocusFirstRef.current = focusFirst
    setActiveSection(id)
    if (focusFirst && id !== null) setFocusSeq(seq => seq + 1)
  }, [clearAimTimer])

  useEffect(() => {
    if (!layerCtx) return
    layerCtx.controllerRef.current = {
      openAndFocus: (sectionId: string) => {
        openSectionNow(sectionId as SubmenuSectionId, true)
      },
      closeSubmenu: () => {
        clearAimTimer()
        pendingFocusFirstRef.current = false
        setActiveSection(null)
      },
    }
    return () => {
      layerCtx.controllerRef.current = null
    }
  }, [layerCtx, openSectionNow, clearAimTimer])

  useLayoutEffect(() => {
    if (!activeSection) {
      setSubmenuPos(null)
      return
    }
    const place = () => {
      const trigger = triggerRefs.current[activeSection]
      const panel = submenuRef.current
      if (!trigger) return
      const box = trigger.getBoundingClientRect()
      if (box.width === 0 && box.height === 0) {
        setSubmenuPos({ left: 8, top: 8, maxHeight: Math.max(120, window.innerHeight - 16) })
        return
      }
      const next = computeSubmenuPosition(
        box,
        { width: panel?.offsetWidth || 248, height: panel?.offsetHeight || 280 },
        { width: window.innerWidth, height: window.innerHeight },
      )
      setSubmenuPos({ left: next.left, top: next.top, maxHeight: next.maxHeight })
    }
    place()
    window.addEventListener('resize', place)
    return () => window.removeEventListener('resize', place)
  }, [activeSection])

  useLayoutEffect(() => {
    if (!activeSection || !pendingFocusFirstRef.current) return
    pendingFocusFirstRef.current = false
    const panel = submenuRef.current
    if (!panel) return
    const firstItem = modalTabStops(panel)[0]
    if (firstItem) {
      firstItem.focus({ preventScroll: true })
    } else {
      triggerRefs.current[activeSection]?.focus({ preventScroll: true })
    }
  }, [activeSection, focusSeq])

  const handleRootMouseMove = (event: ReactMouseEvent) => {
    lastPointerRef.current = { x: event.clientX, y: event.clientY }
  }

  const requestHoverSection = (next: SubmenuSectionId | null, event: ReactMouseEvent) => {
    const point: SubmenuPoint = { x: event.clientX, y: event.clientY }
    if (next === activeSection) {
      clearAimTimer()
      lastPointerRef.current = point
      return
    }
    const submenuBounds = submenuRef.current?.getBoundingClientRect() ?? null
    if (activeSection !== null && isPointInSubmenuTriangle(point, lastPointerRef.current, submenuBounds)) {
      clearAimTimer()
      aimTimerRef.current = setTimeout(() => {
        aimTimerRef.current = null
        setActiveSection(next)
      }, SUBMENU_AIM_DELAY_MS)
      lastPointerRef.current = point
      return
    }
    lastPointerRef.current = point
    openSectionNow(next, false)
  }

  const disableFor = (command: FigmaMainMenuCommand): boolean => {
    if (blocked) return true
    if (VIEW_ALWAYS_ENABLED.has(command)) return false
    if (command === 'set-tool-eyedropper') return !canMutatePage
    if (command === 'find-and-replace') return !canMutatePage
    if (command === 'check-designs' || command === 'select-all' || command === 'zoom-fit') return !page?.children.length
    if (command === 'zoom-selection') return selection.length === 0
    if (command === 'zoom-previous-frame' || command === 'zoom-next-frame') return !hasFrame
    if (command === 'previous-page') return pageIndex <= 0
    if (command === 'next-page') return pageIndex < 0 || pageIndex >= pages.length - 1
    if (command === 'toggle-multi-edit-variants') {
      const status = multiEditVariantsStatus(editor)
      return !status.available || status.disabled
    }
    if (command === 'undo') return readOnly || !editor.canUndo
    if (command === 'redo') return readOnly || !editor.canRedo
    if (command === 'paste' || command === 'paste-in-place' || command === 'paste-properties') return !canMutatePage
    if (command === 'paste-over-selection' || command === 'paste-to-replace') return !mutable
    if (command === 'reverse-order') return !mutable || !canReverseSelectionPath(editor)
    if (TEXT_MUTATE_COMMANDS.has(command)) return !mutable || !nodes.some(node => node.kind === 'text')
    if (command === 'toggle-lock') {
      const item = menu.get('lock-selection') ?? menu.get('unlock-selection')
      return !item || !!item.disabled
    }
    if (command === 'toggle-visibility') {
      const item = menu.get('hide-selection') ?? menu.get('show-selection')
      return !item || !!item.disabled
    }
    if (command === 'ungroup') return !mutable || !selectionCommandAdmission(doc, selection, 'unwrap', parents).ok
    if (command === 'auto-layout') {
      const item = menu.get('auto-layout')
      return item ? !!item.disabled : (autoLayoutActive ? true : !mutable)
    }
    if (command === 'convert-to-slot') return !canMutatePage || hasProtectedSelection || !canConvertToSlot(doc, editor.topSelection(), parents).ok
    if (command === 'convert-slot-to-frame') return !canMutatePage || hasProtectedSelection || !canConvertSlotToFrame(doc, editor.topSelection(), parents).ok
    if (command === 'wrap-in-new-slot') return !canMutatePage || hasProtectedSelection || !canWrapInNewSlot(doc, editor.topSelection(), parents).ok
    if (command === 'reset-slot') return !canMutatePage || hasProtectedSelection || !canResetSlot(doc, selection, parents).ok
    if (command === 'go-to-main-component') return blocked || selection.length !== 1 || !componentSourceId(doc, selection[0], parents)
    if (command === 'push-instance-changes') return !canMutatePage || hasProtectedSelection || !canPushChangesToMainComponent(doc, selection, parents).ok
    if (command === 'restore-main-component') return !canMutatePage || hasProtectedSelection || !canRestoreMainComponent(doc, selection, parents).ok
    if (command === 'suggest-auto-layout') return !canMutatePage || hasProtectedSelection || !canSuggestAutoLayout(doc, editor.topSelection(), parents).ok
    if (command === 'remove-all-auto-layout') return !canMutatePage || hasProtectedSelection || !canRemoveAllAutoLayout(doc, editor.topSelection(), parents).ok
    if (command === 'delete-contents') return !canMutatePage || hasProtectedSelection || !canDeleteContents(doc, editor.topSelection(), parents).ok
    if (command === 'remove-auto-layout' || command === 'group' || command === 'frame-selection') {
      const item = menu.get(command)
      return item ? !!item.disabled : !mutable
    }
    if (COPY_SELECTION_COMMANDS.has(command)) return selection.length === 0
    if (MULTI_SELECTION_COMMANDS.has(command)) return !mutable || nodes.length < 2
    if (MUTATE_SELECTION_COMMANDS.has(command)) {
      if (!mutable) return true
      const item = menu.get(command as EditorCommand)
      return item ? !!item.disabled : false
    }
    const item = menu.get(command as EditorCommand)
    return item ? !!item.disabled : true
  }

  const checkedFor = (command: FigmaMainMenuCommand): boolean | undefined => {
    const prefMeta = figmaPreferenceMeta(command)
    if (prefMeta) return prefs[prefMeta.key]
    if (command === 'toggle-multi-edit-variants') return multiEditVariantsStatus(editor).active
    if (command === 'toggle-pixel-grid') return !!state.pixelGrid
    if (command === 'toggle-layout-grids') return state.showAuthoredLayout !== false
    if (command === 'toggle-rulers') return !!state.rulers
    if (command === 'toggle-lock-guides') return guidesLocked
    if (command === 'toggle-outlines') return !!state.outlines
    if (command === 'toggle-outline-hidden-layers') return state.outlineHiddenLayers !== false
    if (command === 'toggle-outline-object-bounds') return !!state.outlineObjectBounds
    if (command === 'toggle-mask-outlines') return !!prefs.figmaMaskOutlines
    if (command === 'toggle-frame-outlines') return !!prefs.figmaFrameOutlines
    if (command === 'toggle-show-slices') return prefs.figmaShowSlices !== false
    if (command === 'figma-show-comments') return prefs.figmaComments !== false
    if (command === 'figma-show-annotations') return prefs.figmaAnnotations !== false
    if (command === 'toggle-property-labels') return !!prefs.figmaPropertyLabels
    if (command === 'toggle-pixel-preview') return state.pixelPreview > 0
    if (command === 'toggle-overview') return !!state.showOverview
    if (command === 'toggle-dev-mode') return figmaDev
    return undefined
  }

  const runCommand = (command: FigmaMainMenuCommand) => {
    if (command === 'open-layer-find') { requestLayerFind(null, 'find'); return }
    if (command === 'find-and-replace') { requestLayerFind(null, readOnly || protectedPage ? 'find' : 'replace'); return }
    if (command === 'find-next') { requestLayerFindStep(1); return }
    if (command === 'find-previous') { requestLayerFindStep(-1); return }
    if (command === 'toggle-variables-panel') { requestOpenPanel('toggle-variables'); return }
    if (command === 'toggle-memory-usage') { requestOpenPanel('memory-usage'); return }
    if (command === 'toggle-dev-mode') { if (!commitPendingEdits(editor)) return; setFigmaDevMode(!figmaDev); return }
    if (command === 'figma-show-annotations') { interfacePreference.set({ figmaAnnotations: !prefs.figmaAnnotations }); return }
    if (command === 'toggle-property-labels') { interfacePreference.set({ figmaPropertyLabels: !prefs.figmaPropertyLabels }); return }
    if (command === 'accessibility-settings') { requestSettingsSection('accessibility'); openSettings(); return }
    if (isChromeCommand(command)) { runChromeCommand(command); return }
    if (!commitPendingEdits(editor)) return
    void dispatchEditorCommand(editor, command as EditorCommand)
  }

  const preferenceMenuItems = FIGMA_PREFERENCE_ITEMS.filter(item => item.inPreferencesMenu)
  const quickActionShortcut = shortcutLabels('open-command-search', shortcutContext)
  const runLastPluginShortcut = shortcutLabels('figma-run-last-plugin', shortcutContext)

  const renderTrigger = (id: SubmenuSectionId, label: string) => (
    <button
      key={id}
      ref={el => { triggerRefs.current[id] = el }}
      type="button"
      role="menuitem"
      className="figma-submenu-trigger"
      data-figma-menu-section={id}
      data-figma-submenu-trigger={id}
      aria-haspopup="menu"
      aria-expanded={activeSection === id}
      onMouseMove={handleRootMouseMove}
      onMouseEnter={event => requestHoverSection(id, event)}
      onClick={() => openSectionNow(activeSection === id ? null : id, false)}
    >
      <span>{label}</span>
      <ChevronRight size={14} className="figma-submenu-chevron" aria-hidden="true" />
    </button>
  )

  const activeSectionMeta = (() => {
    if (!activeSection) return null
    if (activeSection === 'file' && fullMenu) {
      return { label: copy.file, content: fullMenu.renderFileActions() }
    }
    if (activeSection === 'plugins' && fullMenu) {
      return {
        label: copy.plugins,
        content: (
          <>
            <button
              type="button"
              role="menuitem"
              data-menu-command="open-plugins"
              disabled={fullMenu.pluginsDisabled}
              onClick={() => {
                if (fullMenu.pluginsDisabled) return
                close()
                fullMenu.onOpenPlugins()
              }}
            >
              <span>{copy.managePlugins}</span>
            </button>
            <button
              type="button"
              role="menuitem"
              data-menu-command="figma-run-last-plugin"
              disabled={fullMenu.pluginsDisabled || blocked}
              onClick={() => {
                if (fullMenu.pluginsDisabled || blocked) return
                close()
                if (isChromeCommand('figma-run-last-plugin')) runChromeCommand('figma-run-last-plugin')
              }}
            >
              <span>{copy.runLastPlugin}</span>
              {runLastPluginShortcut && <kbd>{runLastPluginShortcut}</kbd>}
            </button>
          </>
        ),
      }
    }
    if (activeSection === 'preferences') {
      return {
        label: copy.preferences,
        content: (
          <>
            {preferenceMenuItems.map(item => (
              <button
                key={item.command}
                type="button"
                disabled={blocked}
                role="menuitemcheckbox"
                aria-checked={prefs[item.key]}
                data-menu-command={item.command}
                onClick={() => {
                  if (blocked) return
                  close()
                  void dispatchEditorCommand(editor, item.command)
                }}
              >
                <span className="figma-menu-check" aria-hidden="true">
                  {prefs[item.key] ? <Check size={14} /> : null}
                </span>
                <span>{item.label[locale]}</span>
              </button>
            ))}
            <hr role="separator" />
            <button
              type="button"
              role="menuitem"
              data-menu-command="open-settings"
              onClick={() => { close(); openSettings() }}
            >
              <span>{copy.openSettings}</span>
            </button>
            {openShortcuts && (
              <button
                type="button"
                role="menuitem"
                data-menu-command="open-shortcuts"
                onClick={() => { close(); openShortcuts() }}
              >
                <span>{copy.keyboardShortcuts}</span>
              </button>
            )}
          </>
        ),
      }
    }
    const section = FIGMA_MAIN_MENU_SECTIONS.find(entry => entry.id === activeSection)
    if (!section) return null
    const items = section.id === 'object' && autoLayoutActive
      ? section.items.map(item => item.command === 'auto-layout' ? {
          ...item,
          command: 'remove-auto-layout' as const,
          label: { en: 'Remove auto layout', 'zh-CN': '移除自动布局' },
          shortcut: 'remove-auto-layout',
        } : item)
      : section.items
    return {
      label: section.label[locale],
      content: items.map(item => {
        const keyText = item.shortcut ? shortcutLabels(item.shortcut as never, shortcutContext) : ''
        const disabled = disableFor(item.command)
        const checked = item.toggle ? checkedFor(item.command) : undefined
        return (
          <button
            key={`${section.id}:${item.command}`}
            type="button"
            disabled={disabled}
            role={item.toggle ? 'menuitemcheckbox' : 'menuitem'}
            aria-checked={item.toggle ? !!checked : undefined}
            data-menu-command={item.command}
            onClick={() => {
              if (disabled) return
              close()
              runCommand(item.command)
            }}
          >
            {item.toggle && (
              <span className="figma-menu-check" aria-hidden="true">
                {checked ? <Check size={14} /> : null}
              </span>
            )}
            <span>{item.label[locale]}</span>
            {keyText && <kbd>{keyText}</kbd>}
          </button>
        )
      }),
    }
  })()

  const submenuPanel = activeSection && activeSectionMeta ? (
    <div
      ref={submenuRef}
      className="figma-submenu-panel"
      data-figma-submenu-panel={activeSection}
      data-figma-menu-section-panel={activeSection}
      data-ui-mode="figma"
      role="menu"
      aria-label={activeSectionMeta.label}
      onMouseEnter={clearAimTimer}
      style={layerEl ? {
        position: 'fixed',
        zIndex: 812,
        left: submenuPos?.left ?? 8,
        top: submenuPos?.top ?? 8,
        maxHeight: submenuPos?.maxHeight,
      } : undefined}
    >
      {activeSectionMeta.content}
    </div>
  ) : null

  return (
    <>
      {fullMenu && (
        <>
          <button
            type="button"
            role="menuitem"
            data-menu-command="local-home"
            onMouseMove={handleRootMouseMove}
            onMouseEnter={event => requestHoverSection(null, event)}
            onClick={fullMenu.onHome}
          >
            <FolderOpen size={16} aria-hidden="true" />
            <span>{copy.backToHome}</span>
          </button>
          <button
            type="button"
            role="menuitem"
            data-menu-command="open-command-search"
            onMouseMove={handleRootMouseMove}
            onMouseEnter={event => requestHoverSection(null, event)}
            onClick={fullMenu.onQuickActions}
          >
            <Search size={16} aria-hidden="true" />
            <span>{copy.quickActions}</span>
            {quickActionShortcut && <kbd>{quickActionShortcut}</kbd>}
          </button>
          <hr role="separator" />
          {renderTrigger('file', copy.file)}
        </>
      )}
      {FIGMA_MAIN_MENU_SECTIONS.map(section => renderTrigger(section.id, section.label[locale]))}
      {fullMenu && <hr role="separator" />}
      {fullMenu && renderTrigger('plugins', copy.plugins)}
      {renderTrigger('preferences', copy.preferences)}
      {submenuPanel && (layerEl ? createPortal(submenuPanel, layerEl) : <div className="figma-submenu-host">{submenuPanel}</div>)}
    </>
  )
}

export function FigmaMainMenu(props: FigmaMainMenuFullProps) {
  const { onHome, onQuickActions, onOpenPlugins, pluginsDisabled, renderFileActions, ...shared } = props
  return (
    <FigmaMenuBody
      {...shared}
      fullMenu={{ onHome, onQuickActions, onOpenPlugins, pluginsDisabled, renderFileActions }}
    />
  )
}

export function FigmaMainMenuSections(props: FigmaMainMenuSharedProps) {
  return <FigmaMenuBody {...props} />
}

export function FigmaFileHistoryItems({ editor, locale, disabled, shortcutContext, openHistory }: {
  editor: Editor
  locale: InterfaceLocale
  disabled: boolean
  shortcutContext: ShortcutContext
  openHistory: (milestone: boolean) => void
}) {
  const text = fileMenuText[locale]
  const open = (milestone: boolean) => {
    if (disabled || !commitPendingEdits(editor)) return
    openHistory(milestone)
  }
  return <>
    <button type="button" role="menuitem" disabled={disabled} onClick={() => open(false)}>{text.showHistory}</button>
    <button type="button" role="menuitem" disabled={disabled} onClick={() => open(true)}>{text.saveHistory} <kbd>{formatShortcutCombo('Mod+Alt+S', shortcutContext.platform)}</kbd></button>
  </>
}
