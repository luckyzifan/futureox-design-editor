import { ChevronDown, ChevronLeft } from 'lucide-react'
import { recordLocalError } from './local-diagnostics'
import { memo, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent as ReactKeyboardEvent } from 'react'
import { appMenuLabel, buildAppMenuBarModel, type AppMenu, type AppMenuLocale } from './app-menu-bar'
import type { DesktopBridge, DesktopCommand } from './desktop'
import type { UiMode } from './interface-preference'
import { formatShortcutCombo, shortcutBindings, type ShortcutContext } from './shortcut-profiles'
import { isCompositionKey, isPlainKey } from './modal-keyboard'
import { wholeRowsHeight } from './menu-rows'

/** Keep an open dropdown this far inside the viewport's right edge. */
const MENU_VIEWPORT_MARGIN = 8

/** App-owned top menu bar for the Linux desktop shell (#3399).
 * The native Electron/GTK menu bar stays hidden and Alt no longer reveals it;
 * this menu dispatches the same renderer commands as the native menu. */
export const AppMenuBar = memo(function AppMenuBar({ uiMode, locale, desktop, onCommand, shortcutContext, disabled = false, compact = false }: {
  uiMode: UiMode
  locale: AppMenuLocale
  desktop?: DesktopBridge | null
  onCommand: (command: DesktopCommand) => void
  disabled?: boolean
  compact?: boolean
  shortcutContext?: ShortcutContext
}) {
  const launcher = useRef<HTMLButtonElement>(null)
  const [expanded, setExpanded] = useState(false)
  const defaults = useMemo(() => buildAppMenuBarModel(uiMode), [uiMode])
  const [openState, setOpenState] = useState<{ id: string; mode: UiMode; locale: AppMenuLocale } | null>(null)
  const openId = openState?.mode === uiMode && openState.locale === locale ? openState.id : null
  const setOpenId = (id: string | null) => setOpenState(id === null ? null : { id, mode: uiMode, locale })
  const [snapshot, setSnapshot] = useState<{ mode: UiMode; locale: AppMenuLocale; menus: AppMenu[] }>()
  const [recentItems, setRecentItems] = useState<Array<{ index: number; label: string }>>([])
  const menus = snapshot?.mode === uiMode && snapshot.locale === locale ? snapshot.menus : defaults
  useEffect(() => {
    const loadModel = desktop?.linuxMenuModel
    if (!loadModel) return
    let live = true
    let retry: ReturnType<typeof setTimeout> | undefined
    let attempts = 0
    let sequence = 0
    const load = () => {
      if (!live) return
      clearTimeout(retry)
      const request = ++sequence
      void loadModel.call(desktop).then(result => {
        if (!live || request !== sequence || result.status !== 'ok') return
        // The renderer's setInterfaceMode IPC may still be in flight when the
        // menu refresh starts; retry the stale host snapshot instead of
        // dropping the live disabled/checked rows and keeping old dropdowns.
        // The host's menu-updated push below also reloads after it commits.
        if (result.mode !== uiMode || result.locale !== locale) {
          if (attempts < 4) retry = setTimeout(load, 25 * 2 ** attempts++)
          return
        }
        if (result.groups.length !== defaults.length) return
        const items = defaults.map((menu, i): AppMenu => {
          const rows = result.groups[i]
          if (!rows.length) return menu
          return {
            ...menu,
            items: rows.map(row => ({
              type: 'command', id: row.command, command: row.command,
              label: { en: row.label, 'zh-CN': row.label }, group: row.group ? { en: row.group, 'zh-CN': row.group } : undefined, shortcut: row.shortcut,
              checked: row.checked, disabled: row.disabled,
            })),
          }
        })
        setSnapshot({ mode: uiMode, locale, menus: items })
      }).catch(() => { if (live && request === sequence) setSnapshot(undefined) })
    }
    load()
    const unsubscribe = desktop?.onMenuUpdated?.(() => { attempts = 0; load() })
    return () => { live = false; clearTimeout(retry); unsubscribe?.() }
  }, [desktop, defaults, locale, uiMode, openId])
  useEffect(() => {
    if (openId !== 'file' || !desktop?.recentItems) { setRecentItems([]); return }
    let live = true
    void desktop.recentItems().then(result => {
      if (live) setRecentItems(result.status === 'ok' ? result.items : [])
    }).catch(() => { if (live) setRecentItems([]) })
    return () => { live = false }
  }, [openId, desktop, uiMode, locale])
  const root = useRef<HTMLDivElement>(null)
  const triggers = useRef(new Map<string, HTMLButtonElement>())
  const dropdowns = useRef(new Map<string, HTMLDivElement>())
  const idPrefix = useId()

  const close = (menuId?: string) => {
    setOpenId(null)
    setExpanded(false)
    if (menuId) (compact ? launcher.current : triggers.current.get(menuId))?.focus({ preventScroll: true })
  }
  const focusTrigger = (menuId: string) => {
    queueMicrotask(() => triggers.current.get(menuId)?.focus({ preventScroll: true }))
  }
  const switchMenu = (fromId: string, direction: 1 | -1) => {
    const index = menus.findIndex(menu => menu.id === fromId)
    if (index < 0) return
    const next = menus[(index + direction + menus.length) % menus.length]
    setOpenId(next.id)
    focusTrigger(next.id)
  }
  const focusItem = (menuId: string, key: string) => {
    const buttons = [...(dropdowns.current.get(menuId)?.querySelectorAll<HTMLButtonElement>('button:not(:disabled)') ?? [])]
    if (!buttons.length) return
    const active = document.activeElement as HTMLButtonElement | null
    const at = active ? buttons.indexOf(active) : -1
    const next = key === 'Home' ? 0
      : key === 'End' ? buttons.length - 1
      : at < 0 ? (key === 'ArrowUp' ? buttons.length - 1 : 0)
      : (at + (key === 'ArrowDown' ? 1 : -1) + buttons.length) % buttons.length
    buttons[next]?.focus({ preventScroll: true })
    buttons[next]?.scrollIntoView?.({ block: 'nearest' })
  }

  useLayoutEffect(() => {
    const element = openId ? dropdowns.current.get(openId) : undefined
    if (!element) return
    const measure = () => {
      // Every dropdown opens from its trigger's left edge, like Plugins. Only
      // pull it back inside the window when left alignment would run past the
      // viewport's right edge; a wide window keeps Help under its own label
      // instead of right-aligning it (#3636, #3637).
      element.classList.remove('app-menu-dropdown--end')
      const viewportWidth = window.innerWidth
      if (!compact && viewportWidth > 0) {
        const box = element.getBoundingClientRect()
        if (box.width > 0 && box.right > viewportWidth - MENU_VIEWPORT_MARGIN)
          element.classList.add('app-menu-dropdown--end')
      }
      element.style.maxHeight = ''
      const style = window.getComputedStyle(element)
      const available = parseFloat(style.maxHeight)
      if (!Number.isFinite(available)) return
      const borderTop = parseFloat(style.borderTopWidth) || 0
      const borderBottom = parseFloat(style.borderBottomWidth) || 0
      if (element.scrollHeight + borderTop + borderBottom <= available) return
      const rows = Array.from(element.children, row => row instanceof HTMLElement
        ? { top: row.offsetTop, height: row.offsetHeight }
        : { top: 0, height: 0 })
      const bounded = wholeRowsHeight(rows, available - borderTop - borderBottom, 0)
      if (bounded > 0) element.style.maxHeight = `${Math.min(available, bounded + borderTop + borderBottom)}px`
    }
    measure()
    window.addEventListener('resize', measure)
    return () => {
      window.removeEventListener('resize', measure)
      element.style.maxHeight = ''
      element.classList.remove('app-menu-dropdown--end')
    }
  }, [openId, menus, compact])

  useEffect(() => {
    if (!openId && !expanded) return
    const outside = (event: PointerEvent) => {
      if (event.target instanceof Node && !root.current?.contains(event.target)) close()
    }
    const blur = () => close()
    document.addEventListener('pointerdown', outside, true)
    window.addEventListener('blur', blur)
    return () => {
      document.removeEventListener('pointerdown', outside, true)
      window.removeEventListener('blur', blur)
    }
  }, [openId, expanded])

  useEffect(() => {
    setExpanded(false)
    setOpenState(null)
  }, [uiMode, locale, disabled])

  useEffect(() => {
    if (!openId && !expanded) return
    const escape = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.defaultPrevented || event.isComposing || event.keyCode === 229 ||
          event.ctrlKey || event.metaKey || event.altKey || event.shiftKey) return
      event.preventDefault()
      event.stopPropagation()
      close(openId ?? menus[0].id)
    }
    window.addEventListener('keydown', escape)
    return () => window.removeEventListener('keydown', escape)
  }, [openId, expanded, compact, menus])

  const triggerKeyDown = (event: ReactKeyboardEvent<HTMLButtonElement>, menuId: string) => {
    if (!isPlainKey(event)) return
    if (compact && ['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) {
      event.preventDefault(); event.stopPropagation()
      const at = menus.findIndex(menu => menu.id === menuId)
      const next = event.key === 'Home' ? 0 : event.key === 'End' ? menus.length - 1
        : (at + (event.key === 'ArrowUp' ? -1 : 1) + menus.length) % menus.length
      setOpenId(null)
      focusTrigger(menus[next].id)
    } else if (compact && event.key === 'Escape') {
      event.preventDefault(); event.stopPropagation(); close(menuId)
    } else if ((compact && (event.key === 'ArrowLeft' || event.key === 'ArrowRight')) ||
        event.key === 'ArrowDown' || event.key === 'ArrowUp' || event.key === 'Enter' || event.key === ' ') {
      event.preventDefault(); event.stopPropagation()
      setOpenId(menuId)
      queueMicrotask(() => focusItem(menuId, event.key === 'ArrowUp' ? 'ArrowUp' : 'ArrowDown'))
    } else if (event.key === 'Escape' && openId) {
      event.preventDefault(); event.stopPropagation(); setOpenId(null)
    } else if (openId && (event.key === 'ArrowRight' || event.key === 'ArrowLeft')) {
      event.preventDefault(); event.stopPropagation()
      switchMenu(menuId, event.key === 'ArrowRight' ? 1 : -1)
    }
  }

  const dropdownKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>, menuId: string) => {
    if (event.defaultPrevented || isCompositionKey(event.nativeEvent)) return
    if (event.key !== 'Tab' && !isPlainKey(event)) return
    if (event.key === 'Escape' || (compact && event.key === 'ArrowRight')) {
      event.preventDefault(); event.stopPropagation()
      setOpenId(null); focusTrigger(menuId)
    } else if (event.key === 'Tab') {
      close()
    } else if (event.key === 'ArrowDown' || event.key === 'ArrowUp' || event.key === 'Home' || event.key === 'End') {
      event.preventDefault(); event.stopPropagation(); focusItem(menuId, event.key)
    } else if (event.key === 'ArrowRight' || event.key === 'ArrowLeft') {
      event.preventDefault(); event.stopPropagation()
      switchMenu(menuId, event.key === 'ArrowRight' ? 1 : -1)
    }
  }

  const label = locale === 'en' ? 'Application menu' : '应用菜单'
  // The compact menu also contains renderer-only commands with no native
  // accelerator. Use the active layout and overrides when opening a group.
  const labels = new Map<string, string>()
  if (openId && uiMode === 'figma' && shortcutContext?.platform === 'windows' && shortcutContext.profile === 'figma-like') {
    for (const binding of shortcutBindings(shortcutContext)) {
      const command = binding.command === 'tidy-selection' ? 'tidy-up' : binding.command
      if (!labels.has(command)) labels.set(command, formatShortcutCombo(binding.combo, 'windows'))
    }
  }
  const groups = menus.map(menu => {
      const open = openId === menu.id
      const label = appMenuLabel(menu.label, locale)
      const dropdownId = `${idPrefix}-${menu.id}-menu`
      return <div key={menu.id} className="app-menu-item"
        onPointerEnter={() => {
          if ((!openId && !expanded) || openId === menu.id || disabled) return
          setOpenId(menu.id)
          triggers.current.get(menu.id)?.focus({ preventScroll: true })
        }}>
        <button
          ref={node => { if (node) triggers.current.set(menu.id, node); else triggers.current.delete(menu.id) }}
          type="button" role="menuitem" className="app-menu-trigger"
          aria-haspopup="menu" aria-expanded={open} aria-controls={open ? dropdownId : undefined}
          disabled={disabled}
          onClick={() => setOpenId(open && !compact ? null : menu.id)}
          onKeyDown={event => triggerKeyDown(event, menu.id)}>
          {compact && <ChevronLeft size={13} aria-hidden />}{label}
        </button>
        {open && <div
          ref={node => { if (node) dropdowns.current.set(menu.id, node); else dropdowns.current.delete(menu.id) }}
          id={dropdownId} role="menu" aria-label={label}
          className="app-menu-dropdown"
          onKeyDown={event => dropdownKeyDown(event, menu.id)}>
          {menu.id === 'file' && recentItems.length > 0 && <>
            <div className="app-menu-section-label" role="presentation">{locale === 'en' ? 'Open Recent' : '打开最近'}</div>
            {recentItems.map(item => <button key={`recent-${item.index}-${item.label}`} type="button" role="menuitem"
              onClick={() => {
                close(menu.id)
                void desktop?.openRecent?.(item.index)?.catch?.(() => {})
              }}>
              <span>{item.label}</span>
            </button>)}
            <button type="button" role="menuitem" onClick={() => {
              close(menu.id)
              void desktop?.clearRecentDocuments?.().then(() => setRecentItems([])).catch(error => { recordLocalError('desktop', error) })
            }}>{locale === 'en' ? 'Clear Recent Documents' : '清除最近文档'}</button>
            <div className="app-menu-separator" role="separator" />
          </>}
          {menu.items.map((item, itemIndex) => item.type === 'separator'
            ? <div key={`separator-${itemIndex}`} className="app-menu-separator" role="separator" />
            : <button key={`${item.id}-${itemIndex}`} type="button"
              role={item.checked === undefined ? 'menuitem' : 'menuitemcheckbox'} aria-checked={item.checked}
              disabled={item.disabled}
              onClick={() => {
                // Pointer clicks (Linux Chromium) and Enter activation leave
                // focus on the menu item inside role="menu", which modal
                // keyboard ownership would treat as a blocking modal. Close
                // the transient menubar popup back onto its trigger before
                // dispatching the same command as the native menu (#3635,
                // #3653, #3654).
                close(menu.id)
                onCommand(item.command as DesktopCommand)
              }}>
              <span>{item.checked && '✓ '}{item.group && <small>{appMenuLabel(item.group, locale)} › </small>}{appMenuLabel(item.label, locale)}</span>
              {(labels.has(item.command) || item.shortcut) && <kbd>{labels.get(item.command) ?? item.shortcut}</kbd>}
            </button>)}
        </div>}
      </div>
    })
  if (!compact) return <nav ref={root} className="app-menu-bar" role="menubar"
    aria-label={label} data-testid="app-menu-bar">{groups}</nav>
  const visible = expanded || !!openId
  return <nav ref={root} className="app-menu-bar desktop-menu" aria-label={label} data-testid="app-menu-bar"
    onBlur={event => { if (event.relatedTarget instanceof Node && !event.currentTarget.contains(event.relatedTarget)) close() }}>
    <button ref={launcher} type="button" className="desktop-menu-launcher" title={label} aria-label={label}
      aria-haspopup="menu" aria-expanded={visible} aria-controls={idPrefix} disabled={disabled}
      onClick={() => visible ? close() : setExpanded(true)}
      onKeyDown={event => {
        if (!isPlainKey(event) || !['ArrowDown', 'ArrowUp', 'Enter', ' '].includes(event.key)) return
        event.preventDefault(); event.stopPropagation()
        setExpanded(true)
        focusTrigger(menus[event.key === 'ArrowUp' ? menus.length - 1 : 0].id)
      }}><ChevronDown size={16} aria-hidden /></button>
    <div id={idPrefix} className="desktop-menu-groups" role={visible ? 'menu' : undefined} hidden={!visible} aria-label={label}>{groups}</div>
  </nav>
})
