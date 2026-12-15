import { useEffect, useId, useMemo, useRef, useState, type KeyboardEvent as ReactKeyboardEvent } from 'react'
import { appMenuLabel, buildAppMenuBarModel, type AppMenuLocale } from './app-menu-bar'
import type { DesktopCommand } from './desktop'
import type { UiMode } from './interface-preference'

/** App-owned top menu bar for the Linux desktop shell (#3399).
 * The native Electron/GTK menu bar stays hidden and Alt no longer reveals it;
 * this menu dispatches the same renderer commands as the native menu. */
export function AppMenuBar({ uiMode, locale, onCommand, disabled = false }: {
  uiMode: UiMode
  locale: AppMenuLocale
  onCommand: (command: DesktopCommand) => void
  disabled?: boolean
}) {
  const menus = useMemo(() => buildAppMenuBarModel(uiMode), [uiMode])
  const [openId, setOpenId] = useState<string | null>(null)
  const root = useRef<HTMLDivElement>(null)
  const triggers = useRef(new Map<string, HTMLButtonElement>())
  const dropdowns = useRef(new Map<string, HTMLDivElement>())
  const idPrefix = useId()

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

  useEffect(() => {
    if (!openId) return
    const outside = (event: PointerEvent) => {
      if (event.target instanceof Node && !root.current?.contains(event.target)) setOpenId(null)
    }
    const blur = () => setOpenId(null)
    document.addEventListener('pointerdown', outside, true)
    window.addEventListener('blur', blur)
    return () => {
      document.removeEventListener('pointerdown', outside, true)
      window.removeEventListener('blur', blur)
    }
  }, [openId])

  const triggerKeyDown = (event: ReactKeyboardEvent<HTMLButtonElement>, menuId: string) => {
    if (event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) return
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp' || event.key === 'Enter' || event.key === ' ') {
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
    if (event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) return
    if (event.key === 'Escape') {
      event.preventDefault(); event.stopPropagation()
      setOpenId(null); focusTrigger(menuId)
    } else if (event.key === 'Tab') {
      setOpenId(null)
    } else if (event.key === 'ArrowDown' || event.key === 'ArrowUp' || event.key === 'Home' || event.key === 'End') {
      event.preventDefault(); event.stopPropagation(); focusItem(menuId, event.key)
    } else if (event.key === 'ArrowRight' || event.key === 'ArrowLeft') {
      event.preventDefault(); event.stopPropagation()
      switchMenu(menuId, event.key === 'ArrowRight' ? 1 : -1)
    }
  }

  return <nav ref={root} className="app-menu-bar" role="menubar"
    aria-label={locale === 'en' ? 'Application menu' : '应用菜单'} data-testid="app-menu-bar">
    {menus.map((menu, index) => {
      const open = openId === menu.id
      const label = appMenuLabel(menu.label, locale)
      const dropdownId = `${idPrefix}-${menu.id}-menu`
      return <div key={menu.id} className="app-menu-item"
        onPointerEnter={() => { if (openId && openId !== menu.id && !disabled) setOpenId(menu.id) }}>
        <button
          ref={node => { if (node) triggers.current.set(menu.id, node); else triggers.current.delete(menu.id) }}
          type="button" role="menuitem" className="app-menu-trigger"
          aria-haspopup="menu" aria-expanded={open} aria-controls={open ? dropdownId : undefined}
          disabled={disabled}
          onClick={() => setOpenId(open ? null : menu.id)}
          onKeyDown={event => triggerKeyDown(event, menu.id)}>
          {label}
        </button>
        {open && <div
          ref={node => { if (node) dropdowns.current.set(menu.id, node); else dropdowns.current.delete(menu.id) }}
          id={dropdownId} role="menu" aria-label={label}
          className={`app-menu-dropdown${index >= menus.length - 2 ? ' app-menu-dropdown--end' : ''}`}
          onKeyDown={event => dropdownKeyDown(event, menu.id)}>
          {menu.items.map((item, itemIndex) => item.type === 'separator'
            ? <div key={`separator-${itemIndex}`} className="app-menu-separator" role="separator" />
            : <button key={`${item.id}-${itemIndex}`} type="button" role="menuitem"
              onClick={() => { setOpenId(null); onCommand(item.command) }}>
              {appMenuLabel(item.label, locale)}
            </button>)}
        </div>}
      </div>
    })}
  </nav>
}
