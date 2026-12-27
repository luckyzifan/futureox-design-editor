import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { Check, ChevronRight, HelpCircle } from 'lucide-react'
import { interfacePreference, type InterfaceLocale } from './interface-preference'
import { isCompositionKey, modalTabStops, primaryBackdropPress, useModalOwnership } from './modal-keyboard'
import { formatShortcutCombo, type ShortcutPlatform } from './shortcut-profiles'
import { closeShortcutReference, requestShortcutReference, shortcutReferenceOpen } from './shortcut-reference-session'

const HELP_MENU_COPY = {
  'zh-CN': {
    triggerLabel: '帮助与资源',
    menuLabel: '帮助与资源菜单',
    keyboardShortcuts: '键盘快捷键',
    changeKeyboardLayout: '更改键盘布局…',
    changeLanguage: '更改语言…',
    languageMenuLabel: '界面语言',
    preferences: '偏好设置…',
    zhOption: '简体中文',
    enOption: 'English',
  },
  en: {
    triggerLabel: 'Help and resources',
    menuLabel: 'Help and resources menu',
    keyboardShortcuts: 'Keyboard shortcuts',
    changeKeyboardLayout: 'Change keyboard layout…',
    changeLanguage: 'Change language…',
    languageMenuLabel: 'Interface language',
    preferences: 'Preferences…',
    zhOption: '简体中文',
    enOption: 'English',
  },
} as const

export function FigmaHelpMenu({
  locale,
  platform,
  shortcutRefOpen,
  openSettings,
}: {
  locale: InterfaceLocale
  platform: ShortcutPlatform
  shortcutRefOpen: boolean
  openSettings: () => void
}) {
  const copy = HELP_MENU_COPY[locale]
  const shortcutHint = platform === 'mac' ? '⌃⇧?' : 'Ctrl+Shift+?'
  const prefsHint = formatShortcutCombo('Mod+,', platform)
  const [open, setOpen] = useState(false)
  const [languageOpen, setLanguageOpen] = useState(false)
  const triggerRef = useRef<HTMLButtonElement>(null)

  const closeMenu = () => {
    setLanguageOpen(false)
    setOpen(false)
  }

  return (
    <>
      <button
        ref={triggerRef}
        type="button"
        className="figma-help-trigger"
        data-testid="figma-help-trigger"
        aria-label={copy.triggerLabel}
        title={`${copy.triggerLabel} (${shortcutHint})`}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-pressed={open || shortcutRefOpen}
        onClick={() => {
          if (open) {
            closeMenu()
          } else {
            setLanguageOpen(false)
            setOpen(true)
          }
        }}
      >
        <HelpCircle size={16} aria-hidden="true" />
      </button>
      {open && (
        <FigmaHelpMenuPortal
          anchor={triggerRef.current}
          locale={locale}
          shortcutHint={shortcutHint}
          prefsHint={prefsHint}
          languageOpen={languageOpen}
          setLanguageOpen={setLanguageOpen}
          close={closeMenu}
          onShortcuts={() => {
            closeMenu()
            if (shortcutReferenceOpen()) closeShortcutReference()
            else requestShortcutReference(triggerRef.current)
          }}
          onKeyboardLayout={() => {
            closeMenu()
            if (shortcutReferenceOpen()) closeShortcutReference(false)
            requestShortcutReference(triggerRef.current, 'layout')
          }}
          onSelectLocale={next => {
            interfacePreference.set({ locale: next })
            closeMenu()
          }}
          onPreferences={() => {
            closeMenu()
            openSettings()
          }}
        />
      )}
    </>
  )
}

function FigmaHelpMenuPortal({
  anchor,
  locale,
  shortcutHint,
  prefsHint,
  languageOpen,
  setLanguageOpen,
  close,
  onShortcuts,
  onKeyboardLayout,
  onSelectLocale,
  onPreferences,
}: {
  anchor: HTMLElement | null
  locale: InterfaceLocale
  shortcutHint: string
  prefsHint: string
  languageOpen: boolean
  setLanguageOpen: (open: boolean) => void
  close: () => void
  onShortcuts: () => void
  onKeyboardLayout: () => void
  onSelectLocale: (next: InterfaceLocale) => void
  onPreferences: () => void
}) {
  const copy = HELP_MENU_COPY[locale]
  const layerRef = useRef<HTMLDivElement>(null)
  const menuRef = useRef<HTMLDivElement>(null)
  const languageTriggerRef = useRef<HTMLButtonElement>(null)
  const languageMenuRef = useRef<HTMLDivElement>(null)
  const firstRef = useRef<HTMLElement>(null)
  const dismissed = useRef(false)
  const latestClose = useRef(close)
  const latestLangOpen = useRef(languageOpen)
  latestClose.current = close
  latestLangOpen.current = languageOpen

  const [menuPos, setMenuPos] = useState<{ left: number; top: number } | null>(null)
  const [subPos, setSubPos] = useState<{ left: number; top: number } | null>(null)

  useLayoutEffect(() => {
    const menu = menuRef.current
    firstRef.current = menu ? modalTabStops(menu)[0] ?? null : null
  }, [])
  useModalOwnership(layerRef, firstRef, anchor)

  useLayoutEffect(() => {
    const place = () => {
      const box = anchor?.getBoundingClientRect()
      const menu = menuRef.current
      if (!menu) return
      const width = menu.offsetWidth || 228
      const height = menu.offsetHeight || 168
      const margin = 8
      if (box && (box.width > 0 || box.height > 0)) {
        const left = Math.max(margin, Math.min(box.right - width, window.innerWidth - width - margin))
        const above = box.top - height - 8
        const top = above >= margin ? above : Math.max(margin, window.innerHeight - height - margin)
        setMenuPos({ left, top })
      } else {
        setMenuPos({
          left: Math.max(margin, window.innerWidth - width - 16),
          top: Math.max(margin, window.innerHeight - height - 56),
        })
      }
    }
    place()
    window.addEventListener('resize', place)
    return () => window.removeEventListener('resize', place)
  }, [anchor])

  useLayoutEffect(() => {
    if (!languageOpen) {
      setSubPos(null)
      return
    }
    const placeSub = () => {
      const triggerBox = languageTriggerRef.current?.getBoundingClientRect()
      const sub = languageMenuRef.current
      const width = sub?.offsetWidth || 164
      const height = sub?.offsetHeight || 76
      const margin = 8
      if (triggerBox && (triggerBox.width > 0 || triggerBox.height > 0)) {
        const fitsLeft = triggerBox.left - width - 4 >= margin
        const left = fitsLeft
          ? triggerBox.left - width - 4
          : Math.max(margin, Math.min(triggerBox.right + 4, window.innerWidth - width - margin))
        const top = Math.max(margin, Math.min(triggerBox.top - 6, window.innerHeight - height - margin))
        setSubPos({ left, top })
      } else {
        setSubPos({ left: margin, top: margin })
      }
    }
    placeSub()
    window.addEventListener('resize', placeSub)
    return () => window.removeEventListener('resize', placeSub)
  }, [languageOpen])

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
      const sub = languageMenuRef.current
      const inSub = !!sub && !!active && sub.contains(active)
      if (event.key === 'Escape') {
        if (event.ctrlKey || event.metaKey || event.altKey || event.shiftKey) return
        event.preventDefault()
        if (event.repeat) return
        if (latestLangOpen.current) {
          setLanguageOpen(false)
          languageTriggerRef.current?.focus({ preventScroll: true })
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
      if (event.key === 'ArrowRight' || (event.key === 'ArrowLeft' && !inSub)) {
        if (!inSub && active === languageTriggerRef.current) {
          event.preventDefault()
          setLanguageOpen(true)
          queueMicrotask(() => {
            const nextSub = languageMenuRef.current
            if (nextSub) modalTabStops(nextSub)[0]?.focus({ preventScroll: true })
          })
          return
        }
      }
      if (event.key === 'ArrowLeft' && inSub) {
        event.preventDefault()
        setLanguageOpen(false)
        languageTriggerRef.current?.focus({ preventScroll: true })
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
  }, [setLanguageOpen])

  return createPortal(
    <div ref={layerRef} className="file-menu-layer figma-help-menu-layer" onKeyDown={event => event.stopPropagation()}>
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
      <div
        ref={menuRef}
        className="figma-help-menu"
        data-testid="figma-help-menu"
        data-ui-mode="figma"
        role="menu"
        aria-label={copy.menuLabel}
        style={{
          position: 'fixed',
          zIndex: 810,
          left: menuPos?.left ?? 8,
          top: menuPos?.top ?? 8,
        }}
      >
        <button
          type="button"
          role="menuitem"
          data-help-action="keyboard-shortcuts"
          onMouseEnter={() => setLanguageOpen(false)}
          onClick={onShortcuts}
        >
          <span>{copy.keyboardShortcuts}</span>
          <kbd>{shortcutHint}</kbd>
        </button>
        <button
          type="button"
          role="menuitem"
          data-help-action="keyboard-layout"
          onMouseEnter={() => setLanguageOpen(false)}
          onClick={onKeyboardLayout}
        >
          <span>{copy.changeKeyboardLayout}</span>
        </button>
        <button
          ref={languageTriggerRef}
          type="button"
          role="menuitem"
          data-help-action="language"
          aria-haspopup="menu"
          aria-expanded={languageOpen}
          onMouseEnter={() => setLanguageOpen(true)}
          onClick={() => setLanguageOpen(!languageOpen)}
        >
          <span>{copy.changeLanguage}</span>
          <ChevronRight size={14} className="figma-submenu-chevron" aria-hidden="true" />
        </button>
        <hr role="separator" />
        <button
          type="button"
          role="menuitem"
          data-help-action="preferences"
          onMouseEnter={() => setLanguageOpen(false)}
          onClick={onPreferences}
        >
          <span>{copy.preferences}</span>
          <kbd>{prefsHint}</kbd>
        </button>
      </div>
      {languageOpen && (
        <div
          ref={languageMenuRef}
          className="figma-submenu-panel figma-help-submenu"
          data-testid="figma-help-language-menu"
          data-ui-mode="figma"
          role="menu"
          aria-label={copy.languageMenuLabel}
          style={{
            position: 'fixed',
            zIndex: 812,
            left: subPos?.left ?? 8,
            top: subPos?.top ?? 8,
          }}
        >
          {([
            ['zh-CN', copy.zhOption],
            ['en', copy.enOption],
          ] as const).map(([value, label]) => (
            <button
              key={value}
              type="button"
              role="menuitemradio"
              aria-checked={locale === value}
              data-help-locale={value}
              onClick={() => onSelectLocale(value)}
            >
              <span className="figma-menu-check" aria-hidden="true">
                {locale === value ? <Check size={14} /> : null}
              </span>
              <span>{label}</span>
            </button>
          ))}
        </div>
      )}
    </div>,
    document.body,
  )
}
