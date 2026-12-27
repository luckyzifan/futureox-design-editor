import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { Check, ChevronDown, ChevronRight } from 'lucide-react'
import { AnchoredMenu } from './anchored-menu'
import { defaultColorSettings, withDocumentSpace, type ColorSpace } from './color'
import { rewriteDocumentColorsForSpace, type PickerSpace } from './color-field'
import type { Editor } from './engine'
import { computeSubmenuPosition } from './figma-submenu-aim'
import type { InterfaceLocale } from './interface-preference'
import { isCompositionKey, modalTabStops, primaryBackdropPress, useModalOwnership } from './modal-keyboard'
import { commitPendingEdits } from './pending-edits'
import { formatShortcutCombo, type ShortcutPlatform } from './shortcut-profiles'

const TITLE_MENU_COPY = {
  'zh-CN': {
    triggerLabel: '文档操作菜单',
    menuLabel: '文档操作',
    showHistory: '显示版本历史',
    localLibraries: '本地组件库',
    exportAssets: '导出…',
    colorProfile: '色彩配置',
    colorProfileMenuLabel: '文档色彩配置',
    srgb: 'sRGB',
    displayP3: 'Display P3',
    colorSettings: '色彩与 HDR 设置…',
    duplicate: '创建副本',
    rename: '重命名',
    srgbShort: 'sRGB',
    p3Short: 'P3',
  },
  en: {
    triggerLabel: 'Document actions menu',
    menuLabel: 'Document actions',
    showHistory: 'Show version history',
    localLibraries: 'Local libraries',
    exportAssets: 'Export…',
    colorProfile: 'Color profile',
    colorProfileMenuLabel: 'Document color profile',
    srgb: 'sRGB',
    displayP3: 'Display P3',
    colorSettings: 'Color & HDR settings…',
    duplicate: 'Duplicate',
    rename: 'Rename',
    srgbShort: 'sRGB',
    p3Short: 'P3',
  },
} as const

export function FigmaTitleMenu({
  editor,
  locale,
  platform,
  disabled,
  readOnly,
  canHistory,
  canLibraries,
  canDuplicate,
  canRename,
  onShowHistory,
  onOpenLibraries,
  onExport,
  onOpenColorSettings,
  onDuplicate,
  onRename,
}: {
  editor: Editor
  locale: InterfaceLocale
  platform: ShortcutPlatform
  disabled: boolean
  readOnly: boolean
  canHistory: boolean
  canLibraries: boolean
  canDuplicate: boolean
  canRename: boolean
  onShowHistory: () => void
  onOpenLibraries: () => void
  onExport: () => void
  onOpenColorSettings: () => void
  onDuplicate: () => void
  onRename: () => void
}) {
  const copy = TITLE_MENU_COPY[locale]
  const [open, setOpen] = useState(false)
  const [colorOpen, setColorOpen] = useState(false)
  const triggerRef = useRef<HTMLButtonElement>(null)

  const closeMenu = () => {
    setColorOpen(false)
    setOpen(false)
  }

  const currentSpace: PickerSpace = editor.state.doc.colorManagement?.documentSpace === 'display-p3'
    ? 'display-p3'
    : 'srgb'

  const applyColorSpace = (next: ColorSpace) => {
    if (disabled || readOnly) return
    if (!commitPendingEdits(editor)) return
    const result = editor.change('指定文档色彩空间', draft => {
      const current = (draft.colorManagement || defaultColorSettings()).documentSpace
      if ((current === 'srgb' || current === 'display-p3') && (next === 'srgb' || next === 'display-p3') && current !== next) {
        rewriteDocumentColorsForSpace(draft, current as PickerSpace, next, 'assign')
      }
      if (!draft.colorManagement && (!draft.rasterProfile || draft.rasterProfile === 'analytic')) {
        draft.rasterProfile = 'figma'
      }
      draft.colorManagement = withDocumentSpace(draft.colorManagement, next)
      draft.schemaVersion = Math.max(draft.schemaVersion, 3) as typeof draft.schemaVersion
    })
    if (result?.status === 'rejected') return
    closeMenu()
  }

  return (
    <>
      <button
        ref={triggerRef}
        type="button"
        className="figma-title-menu-trigger"
        data-testid="figma-title-menu-trigger"
        aria-label={copy.triggerLabel}
        title={copy.triggerLabel}
        aria-haspopup="menu"
        aria-expanded={open}
        disabled={disabled}
        onClick={() => {
          if (open) closeMenu()
          else {
            setColorOpen(false)
            setOpen(true)
          }
        }}
      >
        <ChevronDown size={14} aria-hidden="true" />
      </button>
      {open && (
        <FigmaTitleMenuPortal
          anchor={triggerRef.current}
          locale={locale}
          platform={platform}
          currentSpace={currentSpace}
          colorOpen={colorOpen}
          setColorOpen={setColorOpen}
          readOnly={readOnly || disabled}
          canHistory={canHistory}
          canLibraries={canLibraries}
          canDuplicate={canDuplicate}
          canRename={canRename}
          close={closeMenu}
          onShowHistory={() => { closeMenu(); onShowHistory() }}
          onOpenLibraries={() => { closeMenu(); onOpenLibraries() }}
          onExport={() => { closeMenu(); onExport() }}
          onSelectColorSpace={applyColorSpace}
          onOpenColorSettings={() => { closeMenu(); onOpenColorSettings() }}
          onDuplicate={() => { closeMenu(); onDuplicate() }}
          onRename={() => { closeMenu(); onRename() }}
        />
      )}
    </>
  )
}

function FigmaTitleMenuPortal({
  anchor,
  locale,
  platform,
  currentSpace,
  colorOpen,
  setColorOpen,
  readOnly,
  canHistory,
  canLibraries,
  canDuplicate,
  canRename,
  close,
  onShowHistory,
  onOpenLibraries,
  onExport,
  onSelectColorSpace,
  onOpenColorSettings,
  onDuplicate,
  onRename,
}: {
  anchor: HTMLElement | null
  locale: InterfaceLocale
  platform: ShortcutPlatform
  currentSpace: PickerSpace
  colorOpen: boolean
  setColorOpen: (open: boolean) => void
  readOnly: boolean
  canHistory: boolean
  canLibraries: boolean
  canDuplicate: boolean
  canRename: boolean
  close: () => void
  onShowHistory: () => void
  onOpenLibraries: () => void
  onExport: () => void
  onSelectColorSpace: (next: ColorSpace) => void
  onOpenColorSettings: () => void
  onDuplicate: () => void
  onRename: () => void
}) {
  const copy = TITLE_MENU_COPY[locale]
  const exportHint = formatShortcutCombo('Mod+Shift+E', platform)
  const layerRef = useRef<HTMLDivElement>(null)
  const menuRef = useRef<HTMLDivElement>(null)
  const colorTriggerRef = useRef<HTMLButtonElement>(null)
  const colorSubmenuRef = useRef<HTMLDivElement>(null)
  const firstRef = useRef<HTMLElement>(null)
  const dismissed = useRef(false)
  const latestClose = useRef(close)
  const latestColorOpen = useRef(colorOpen)
  latestClose.current = close
  latestColorOpen.current = colorOpen

  const [subPos, setSubPos] = useState<{ left: number; top: number; maxHeight: number } | null>(null)

  useLayoutEffect(() => {
    const menu = menuRef.current
    firstRef.current = menu ? modalTabStops(menu)[0] ?? null : null
  }, [])
  useModalOwnership(layerRef, firstRef, anchor)

  useLayoutEffect(() => {
    if (!colorOpen) {
      setSubPos(null)
      return
    }
    const placeSub = () => {
      const box = colorTriggerRef.current?.getBoundingClientRect()
      const sub = colorSubmenuRef.current
      if (!box || (box.width === 0 && box.height === 0)) {
        setSubPos({ left: 8, top: 8, maxHeight: 320 })
        return
      }
      const next = computeSubmenuPosition(
        box,
        { width: sub?.offsetWidth || 196, height: sub?.offsetHeight || 120 },
        { width: window.innerWidth, height: window.innerHeight },
      )
      setSubPos({ left: next.left, top: next.top, maxHeight: next.maxHeight })
    }
    placeSub()
    window.addEventListener('resize', placeSub)
    return () => window.removeEventListener('resize', placeSub)
  }, [colorOpen])

  useEffect(() => {
    const onKey = (raw: Event) => {
      raw.stopImmediatePropagation()
      if (raw.type !== 'keydown') {
        raw.preventDefault()
        return
      }
      const event = raw as KeyboardEvent
      if (event.defaultPrevented || isCompositionKey(event)) return
      const active = document.activeElement as HTMLElement | null
      const menu = menuRef.current
      const sub = colorSubmenuRef.current
      const inSub = !!sub && !!active && sub.contains(active)
      if (event.key === 'Escape') {
        if (event.ctrlKey || event.metaKey || event.altKey || event.shiftKey) return
        event.preventDefault()
        if (event.repeat) return
        if (latestColorOpen.current) {
          setColorOpen(false)
          colorTriggerRef.current?.focus({ preventScroll: true })
          return
        }
        latestClose.current()
        return
      }
      const scope = inSub && sub ? sub : menu
      const items = scope ? modalTabStops(scope) : []
      if (event.key === 'Tab') {
        event.preventDefault()
        const at = active ? items.indexOf(active) : -1
        const next = event.shiftKey
          ? at <= 0 ? items.length - 1 : at - 1
          : at < 0 || at === items.length - 1 ? 0 : at + 1
        items[next]?.focus({ preventScroll: true })
        return
      }
      if (!scope || !items.length) {
        event.preventDefault()
        return
      }
      if (event.key === 'ArrowRight' && !inSub && active === colorTriggerRef.current) {
        event.preventDefault()
        setColorOpen(true)
        queueMicrotask(() => {
          const nextSub = colorSubmenuRef.current
          if (nextSub) modalTabStops(nextSub)[0]?.focus({ preventScroll: true })
        })
        return
      }
      if (event.key === 'ArrowLeft' && inSub) {
        event.preventDefault()
        setColorOpen(false)
        colorTriggerRef.current?.focus({ preventScroll: true })
        return
      }
      if (['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) {
        event.preventDefault()
        const at = active ? items.indexOf(active) : -1
        const forward = event.key === 'ArrowDown'
        const next = event.key === 'Home' ? 0 : event.key === 'End' ? items.length - 1
          : at < 0 ? (forward ? 0 : items.length - 1)
            : (at + (forward ? 1 : -1) + items.length) % items.length
        items[next]?.focus({ preventScroll: true })
        return
      }
      if (event.key === 'Enter' || event.key === ' ') {
        event.preventDefault()
        if (!event.repeat && active instanceof HTMLButtonElement && items.includes(active)) active.click()
        return
      }
      event.preventDefault()
    }
    for (const type of ['keydown', 'keypress', 'copy', 'cut', 'paste', 'beforeinput']) {
      window.addEventListener(type, onKey, true)
    }
    const onBlur = () => latestClose.current()
    window.addEventListener('blur', onBlur)
    return () => {
      for (const type of ['keydown', 'keypress', 'copy', 'cut', 'paste', 'beforeinput']) {
        window.removeEventListener(type, onKey, true)
      }
      window.removeEventListener('blur', onBlur)
    }
  }, [setColorOpen])

  return createPortal(
    <div ref={layerRef} className="file-menu-layer figma-title-menu-layer" onKeyDown={event => event.stopPropagation()}>
      <div
        className="menu-scrim"
        onPointerDownCapture={event => {
          if (event.target !== event.currentTarget) return
          primaryBackdropPress(event, () => {
            dismissed.current = true
            close()
          })
        }}
        onPointerDown={event => event.stopPropagation()}
        onClick={event => {
          if (event.target !== event.currentTarget) return
          event.preventDefault()
          event.stopPropagation()
          if (dismissed.current) {
            dismissed.current = false
            return
          }
          if (event.button === 0) close()
        }}
        onContextMenu={event => {
          event.preventDefault()
          event.stopPropagation()
        }}
      />
      <AnchoredMenu
        anchor={anchor}
        menuRef={menuRef}
        className="figma-title-menu"
        dataUiMode="figma"
        dataTestId="figma-title-menu"
        prefer="below"
        role="menu"
        label={copy.menuLabel}
      >
        <button
          type="button"
          role="menuitem"
          data-title-action="show-history"
          disabled={!canHistory}
          onMouseEnter={() => setColorOpen(false)}
          onClick={onShowHistory}
        >
          <span>{copy.showHistory}</span>
        </button>
        <button
          type="button"
          role="menuitem"
          data-title-action="local-libraries"
          disabled={!canLibraries}
          onMouseEnter={() => setColorOpen(false)}
          onClick={onOpenLibraries}
        >
          <span>{copy.localLibraries}</span>
        </button>
        <button
          type="button"
          role="menuitem"
          data-title-action="export"
          onMouseEnter={() => setColorOpen(false)}
          onClick={onExport}
        >
          <span>{copy.exportAssets}</span>
          <kbd>{exportHint}</kbd>
        </button>
        <hr role="separator" />
        <button
          ref={colorTriggerRef}
          type="button"
          role="menuitem"
          data-title-action="color-profile"
          data-testid="figma-title-color-profile-trigger"
          aria-haspopup="menu"
          aria-expanded={colorOpen}
          disabled={readOnly}
          onMouseEnter={() => { if (!readOnly) setColorOpen(true) }}
          onClick={() => { if (!readOnly) setColorOpen(!colorOpen) }}
        >
          <span>{copy.colorProfile}</span>
          <span className="figma-title-menu-meta">
            {currentSpace === 'display-p3' ? copy.p3Short : copy.srgbShort}
          </span>
          <ChevronRight size={14} className="figma-submenu-chevron" aria-hidden="true" />
        </button>
        <hr role="separator" />
        <button
          type="button"
          role="menuitem"
          data-title-action="duplicate"
          disabled={!canDuplicate}
          onMouseEnter={() => setColorOpen(false)}
          onClick={onDuplicate}
        >
          <span>{copy.duplicate}</span>
        </button>
        <button
          type="button"
          role="menuitem"
          data-title-action="rename"
          disabled={!canRename}
          onMouseEnter={() => setColorOpen(false)}
          onClick={onRename}
        >
          <span>{copy.rename}</span>
        </button>
      </AnchoredMenu>
      {colorOpen && !readOnly && (
        <div
          ref={colorSubmenuRef}
          className="figma-submenu-panel figma-title-submenu"
          data-testid="figma-title-color-profile-menu"
          data-ui-mode="figma"
          role="menu"
          aria-label={copy.colorProfileMenuLabel}
          style={{
            position: 'fixed',
            zIndex: 812,
            left: subPos?.left ?? 8,
            top: subPos?.top ?? 8,
            maxHeight: subPos?.maxHeight,
          }}
        >
          <button
            type="button"
            role="menuitemradio"
            aria-checked={currentSpace === 'srgb'}
            data-color-profile="srgb"
            onClick={() => onSelectColorSpace('srgb')}
          >
            <span className="figma-menu-check" aria-hidden="true">
              {currentSpace === 'srgb' ? <Check size={14} /> : null}
            </span>
            <span>{copy.srgb}</span>
          </button>
          <button
            type="button"
            role="menuitemradio"
            aria-checked={currentSpace === 'display-p3'}
            data-color-profile="display-p3"
            onClick={() => onSelectColorSpace('display-p3')}
          >
            <span className="figma-menu-check" aria-hidden="true">
              {currentSpace === 'display-p3' ? <Check size={14} /> : null}
            </span>
            <span>{copy.displayP3}</span>
          </button>
          <hr role="separator" />
          <button
            type="button"
            role="menuitem"
            data-title-action="color-settings"
            onClick={onOpenColorSettings}
          >
            <span>{copy.colorSettings}</span>
          </button>
        </div>
      )}
    </div>,
    document.body,
  )
}
