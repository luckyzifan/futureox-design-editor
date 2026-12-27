import {
  Fragment,
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type ButtonHTMLAttributes,
  type FocusEvent as ReactFocusEvent,
  type CSSProperties,
  type KeyboardEvent as ReactKeyboardEvent,
  type ReactNode,
  type Ref,
} from 'react'
import { createPortal } from 'react-dom'
import { interfacePreference, type UiMode } from './interface-preference'
import { menuPlacementScale } from './menu-placement-scale'
import { isCompositionKey, isPlainKey, modalOwnsKeyboard, releaseFocusToCanvas } from './modal-keyboard'
import './app-select.css'

export type AppSelectOption<T extends string = string> = {
  value: T
  label: ReactNode
  /** Optional concise label shown inside the closed trigger button. */
  triggerLabel?: ReactNode
  /** Optional keyboard shortcut badge rendered on the trailing side of the listbox option. */
  shortcut?: string
  disabled?: boolean
  /** Optional heading rendered once before the first option of the group. */
  group?: string
}

type Placement = { left: number; top: number; width: number; maxHeight: number }

/**
 * Visible rect of the nearest scrolling ancestor (settings content, modal body,
 * dialog body). The menu stays inside it and flips above near the lower edge,
 * so it never overlays a dialog footer such as the Done button (#3459, #3460).
 */
function scrollBounds(start: HTMLElement): { top: number; bottom: number } | null {
  if (typeof window === 'undefined' || typeof window.getComputedStyle !== 'function') return null
  for (let node = start.parentElement; node && node !== document.body && node !== document.documentElement; node = node.parentElement) {
    const overflowY = window.getComputedStyle(node).overflowY
    if (overflowY !== 'auto' && overflowY !== 'scroll') continue
    const rect = node.getBoundingClientRect()
    if (rect.height > 0) return { top: rect.top, bottom: rect.bottom }
  }
  return null
}

function containsTarget(element: HTMLElement | null, target: EventTarget | null): boolean {
  if (!element || !target) return false
  return typeof Node !== 'undefined' && target instanceof Node ? element.contains(target) : false
}

/**
 * In-app rounded select menu. The native <select> popup is OS-drawn on Linux
 * (square, thin border, solid blue current row), so dialogs use this listbox
 * inside their own `[role="dialog"]` root instead. Focus stays on the combobox
 * trigger, which keeps modal focus traps, inert backgrounds and Tab order
 * intact; the menu portals into the nearest dialog rather than document.body.
 */
export function AppSelect<T extends string>({
  id,
  name,
  value,
  options,
  onChange,
  ariaLabel,
  ariaLabelledBy,
  ariaDescribedBy,
  ariaInvalid,
  disabled = false,
  tabIndex,
  className,
  triggerClassName,
  menuClassName,
  triggerStyle,
  menuStyle,
  triggerRef,
  triggerTestId,
  menuTestId,
  uiMode,
  minMenuWidth = 160,
  placeholder,
  menuHeader,
  onOptionHover,
  onDocumentHistory,
  triggerProps,
  onTriggerKeyDown,
}: {
  id?: string
  name?: string
  value: T
  options: readonly AppSelectOption<T>[]
  onChange: (value: T) => void
  onOptionHover?: (value: T | null) => void
  /** Closed document-editing selects may forward history keys, never text/menu keys. */
  onDocumentHistory?: (redo: boolean) => void
  ariaLabel?: string
  ariaLabelledBy?: string
  ariaDescribedBy?: string
  ariaInvalid?: boolean | 'false' | 'true' | 'grammar' | 'spelling'
  disabled?: boolean
  tabIndex?: number
  className?: string
  triggerClassName?: string
  menuClassName?: string
  triggerStyle?: CSSProperties
  menuStyle?: CSSProperties
  triggerRef?: Ref<HTMLButtonElement>
  triggerTestId?: string
  menuTestId?: string
  uiMode?: UiMode
  minMenuWidth?: number
  placeholder?: ReactNode
  triggerProps?: Omit<ButtonHTMLAttributes<HTMLButtonElement>, 'role' | 'className' | 'id' | 'type' | 'disabled' | 'value'> & Record<string, unknown>
  onTriggerKeyDown?: (event: ReactKeyboardEvent<HTMLButtonElement>) => void
  /** Optional interactive header rendered inside the open listbox, such as a search
   * field. Pointer events there stay inside the menu and are not dismissed. */
  menuHeader?: ReactNode
}) {
  const menuId = useId()
  const trigger = useRef<HTMLButtonElement>(null)
  const setTrigger = useCallback((node: HTMLButtonElement | null) => {
    trigger.current = node
    if (typeof triggerRef === 'function') triggerRef(node)
    else if (triggerRef && typeof triggerRef === 'object') (triggerRef as { current: HTMLButtonElement | null }).current = node
  }, [triggerRef])
  const menu = useRef<HTMLDivElement>(null)
  const released = useRef(false)
  const [open, setOpen] = useState(false)
  const [portal, setPortal] = useState<HTMLElement | null>(null)
  const [resolvedUiMode, setResolvedUiMode] = useState<UiMode>(() => uiMode ?? interfacePreference.getSnapshot().uiMode)
  const [active, setActive] = useState(0)
  const [placement, setPlacement] = useState<Placement>({ left: 8, top: 8, width: Math.max(minMenuWidth, 120), maxHeight: 240 })
  const onOptionHoverRef = useRef(onOptionHover)
  onOptionHoverRef.current = onOptionHover
  const hoveredValueRef = useRef<T | null>(null)
  const emitHover = useCallback((next: T | null) => {
    if (hoveredValueRef.current === next) return
    hoveredValueRef.current = next
    onOptionHoverRef.current?.(next)
  }, [])
  const selectedIndex = options.findIndex(option => option.value === value)
  const selected = selectedIndex >= 0 ? options[selectedIndex] : undefined

  const firstEnabled = useCallback(() => {
    const index = options.findIndex(option => !option.disabled)
    return index >= 0 ? index : 0
  }, [options])

  const lastEnabled = useCallback(() => {
    for (let index = options.length - 1; index >= 0; index -= 1) {
      if (!options[index].disabled) return index
    }
    return 0
  }, [options])

  const moveActive = useCallback((from: number, delta: 1 | -1) => {
    const total = options.length
    if (total === 0) return from
    let next = from
    for (let step = 0; step < total; step += 1) {
      next = (next + delta + total) % total
      if (!options[next]?.disabled) return next
    }
    return from
  }, [options])

  const place = useCallback(() => {
    const button = trigger.current
    if (!button) return
    const rect = button.getBoundingClientRect()
    const viewW = typeof window !== 'undefined' && window.innerWidth > 0 ? window.innerWidth : 1024
    const viewH = typeof window !== 'undefined' && window.innerHeight > 0 ? window.innerHeight : 768
    const margin = 8
    const menuEl = menu.current
    const { scale, zoom } = menuPlacementScale(menuEl, portal)
    // The menu is never narrower than its trigger, so labels longer than
    // minMenuWidth are not clipped (#3478, #3480); long options wrap inside
    // this width instead of scrolling horizontally.
    const width = Math.round(Math.min(
      Math.max(rect.width, minMenuWidth * scale),
      Math.max(120, viewW - margin * 2),
    ))
    const scaled = (value: number) => zoom ? value / scale : value
    const layoutWidth = width / scale
    if (menuEl) menuEl.style.width = `${layoutWidth}px`
    const bounds = scrollBounds(button)
    const boundTop = Math.max(margin, bounds ? bounds.top : 0)
    const boundBottom = Math.min(viewH - margin, bounds ? bounds.bottom : viewH)
    const contentHeight = menuEl && menuEl.scrollHeight > 0 ? (menuEl.scrollHeight + 2) * scale : 0
    const wanted = Math.max((options.length * 30 + 10) * scale, contentHeight)
    const belowRoom = boundBottom - rect.bottom - 4
    const aboveRoom = rect.top - boundTop - 4
    const maxHeight = Math.max(60 * scale, Math.min(wanted, Math.max(belowRoom, aboveRoom), boundBottom - boundTop))
    const opensBelow = belowRoom >= Math.min(wanted, maxHeight) || belowRoom >= aboveRoom
    const wantedTop = opensBelow ? rect.bottom + 4 : rect.top - maxHeight - 4
    const top = Math.round(Math.min(Math.max(wantedTop, boundTop), Math.max(boundTop, boundBottom - maxHeight)))
    const left = Math.round(Math.max(margin, Math.min(rect.left, viewW - width - margin)))
    const clean = (value: number) => Number(value.toFixed(4))
    const next = {
      left: clean(scaled(left)),
      top: clean(scaled(top)),
      width: clean(layoutWidth),
      maxHeight: clean(maxHeight / scale),
    }
    setPlacement(previous => (
      previous.left === next.left && previous.top === next.top
      && previous.width === next.width && previous.maxHeight === next.maxHeight
        ? previous
        : next
    ))
  }, [minMenuWidth, options.length, portal])

  const show = useCallback(() => {
    const button = trigger.current
    if (!button || disabled) return
    released.current = false
    button.focus({ preventScroll: true })
    const dialogRoot = button.closest<HTMLElement>('[role="dialog"]')
    const ancestorMode = button.closest<HTMLElement>('[data-ui-mode]')?.dataset.uiMode
      ?? button.closest<HTMLElement>('[data-geometry-mode]')?.dataset.geometryMode
    const nextMode: UiMode = uiMode
      ?? (ancestorMode === 'figma' || ancestorMode === 'sketch' ? ancestorMode : interfacePreference.getSnapshot().uiMode)
    setResolvedUiMode(nextMode)
    setPortal(dialogRoot ?? document.body)
    setActive(selectedIndex >= 0 ? selectedIndex : firstEnabled())
    setOpen(true)
  }, [disabled, firstEnabled, selectedIndex, uiMode])

  const close = useCallback((restoreFocus = false) => {
    emitHover(null)
    released.current = true
    setOpen(false)
    if (restoreFocus) trigger.current?.focus({ preventScroll: true })
  }, [emitHover])

  const choose = useCallback((next: T) => {
    if (disabled) return
    close(true)
    if (next !== value) onChange(next)
  }, [close, disabled, onChange, value])

  useLayoutEffect(() => {
    if (!open) return
    place()
    const onResize = () => place()
    const onScroll = (event: Event) => {
      if (containsTarget(menu.current, event.target)) return
      released.current = true
      setOpen(false)
    }
    const onBlur = () => close()
    window.addEventListener('blur', onBlur)
    window.addEventListener('resize', onResize)
    window.addEventListener('scroll', onScroll, true)
    return () => {
      window.removeEventListener('blur', onBlur)
      window.removeEventListener('resize', onResize)
      window.removeEventListener('scroll', onScroll, true)
    }
  }, [open, place, close])

  useEffect(() => {
    if (!open) emitHover(null)
  }, [open, emitHover])

  useEffect(() => () => { emitHover(null) }, [emitHover])

  useEffect(() => {
    if (disabled) setOpen(false)
  }, [disabled])

  useEffect(() => {
    if (!open) return
    const outside = (event: Event) => {
      if (containsTarget(trigger.current, event.target) || containsTarget(menu.current, event.target)) return
      released.current = true
      setOpen(false)
    }
    document.addEventListener('pointerdown', outside, true)
    return () => document.removeEventListener('pointerdown', outside, true)
  }, [open])

  useEffect(() => {
    if (!open) return
    menu.current?.querySelector<HTMLElement>(`[data-option-index="${active}"]`)?.scrollIntoView?.({ block: 'nearest' })
  }, [open, active])

  const handleTriggerKeyDown = (event: ReactKeyboardEvent<HTMLButtonElement>) => {
    if (disabled) return
    if (!open && onDocumentHistory && !event.defaultPrevented && !event.nativeEvent.isComposing &&
        !event.altKey && !event.getModifierState('AltGraph') && event.ctrlKey !== event.metaKey &&
        event.key.toLowerCase() === 'z' && !modalOwnsKeyboard(event.currentTarget)) {
      event.preventDefault()
      event.stopPropagation()
      onDocumentHistory(event.shiftKey)
      return
    }
    if (event.key === 'Tab' && open && !event.ctrlKey && !event.metaKey && !event.altKey) {
      close(false)
      return
    }
    if (!isPlainKey(event)) return
    if (!open && (event.key === 'Enter' || (event.key === ' ' && !released.current))) {
      event.preventDefault()
      event.stopPropagation()
      show()
      return
    }
    if (!open && event.key === 'Escape' && !modalOwnsKeyboard(event.currentTarget)) {
      event.preventDefault()
      event.stopPropagation()
      releaseFocusToCanvas(event.currentTarget)
      return
    }
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      if (!open && released.current && !modalOwnsKeyboard(event.currentTarget)) return
      event.preventDefault()
      event.stopPropagation()
      if (!open) show()
      else {
        const next = moveActive(active, event.key === 'ArrowDown' ? 1 : -1)
        setActive(next)
        const opt = options[next]
        emitHover(opt && !opt.disabled ? opt.value : null)
      }
    } else if (event.key === 'Home' && open) {
      event.preventDefault()
      event.stopPropagation()
      const next = firstEnabled()
      setActive(next)
      const opt = options[next]
      emitHover(opt && !opt.disabled ? opt.value : null)
    } else if (event.key === 'End' && open) {
      event.preventDefault()
      event.stopPropagation()
      const next = lastEnabled()
      setActive(next)
      const opt = options[next]
      emitHover(opt && !opt.disabled ? opt.value : null)
    } else if ((event.key === 'Enter' || event.key === ' ') && open) {
      event.preventDefault()
      event.stopPropagation()
      const option = options[active]
      if (option && !option.disabled) choose(option.value)
    } else if (event.key === 'Escape' && open) {
      event.preventDefault()
      event.stopPropagation()
      close(true)
    } else if (event.key === 'Tab' && open) {
      close(false)
    }
  }

  return (
    <>
      <div className={`app-select${className ? ` ${className}` : ''}`}>
        <button
          {...triggerProps}
          ref={setTrigger}
          id={id}
          name={name}
          type="button"
          role="combobox"
          className={`app-select-trigger${triggerClassName ? ` ${triggerClassName}` : ''}`}
          style={triggerStyle}
          aria-label={ariaLabel}
          aria-labelledby={ariaLabelledBy}
          aria-describedby={ariaDescribedBy}
          aria-invalid={ariaInvalid === undefined || ariaInvalid === false ? undefined : ariaInvalid}
          aria-haspopup="listbox"
          aria-expanded={open}
          aria-controls={open ? menuId : undefined}
          title={typeof (selected?.triggerLabel ?? selected?.label ?? placeholder) === 'string' ? String(selected?.triggerLabel ?? selected?.label ?? placeholder) : undefined}
          aria-activedescendant={open ? `${menuId}-option-${active}` : undefined}
          disabled={disabled}
          tabIndex={tabIndex}
          data-value={value}
          data-testid={triggerTestId}
          data-document-history={onDocumentHistory ? '' : undefined}
          onClick={() => { if (open) close(true); else show() }}
          onBlur={event => {
            released.current = false
            ;(triggerProps?.onBlur as ((event: ReactFocusEvent<HTMLButtonElement>) => void) | undefined)?.(event)
          }}
          onKeyDown={event => {
            if (isCompositionKey(event.nativeEvent)) return
            ;(triggerProps?.onKeyDown as ((event: ReactKeyboardEvent<HTMLButtonElement>) => void) | undefined)?.(event)
            if (!event.defaultPrevented) onTriggerKeyDown?.(event)
            if (!event.defaultPrevented) handleTriggerKeyDown(event)
            // A host Escape handler may restore canvas focus itself. Close
            // the portal without stealing that focus on the next open.
            else if (open && event.key === 'Escape' && !isCompositionKey(event.nativeEvent) &&
                !event.ctrlKey && !event.metaKey && !event.altKey && !event.shiftKey &&
                event.currentTarget.ownerDocument.activeElement !== event.currentTarget) close(false)
          }}
        >
          <span className="app-select-label">{selected?.triggerLabel ?? selected?.label ?? placeholder ?? ''}</span>
          <span className="app-select-chevron" aria-hidden="true">▾</span>
        </button>
      </div>
      {open && portal && createPortal(
        <div
          ref={menu}
          id={menuId}
          role="listbox"
          aria-label={ariaLabel}
          aria-labelledby={ariaLabelledBy}
          className={`app-select-menu${menuClassName ? ` ${menuClassName}` : ''}`}
          data-ui-mode={uiMode ?? resolvedUiMode}
          data-testid={menuTestId}
          style={{ left: placement.left, top: placement.top, width: placement.width, maxHeight: placement.maxHeight, ...menuStyle }}
          onMouseDown={event => { if ((event.target as Element | null)?.closest?.('input,textarea,select')) return; event.preventDefault() }}
          onKeyDown={event => {
            if (!isPlainKey(event) || event.key !== 'Escape') return
            event.preventDefault()
            event.stopPropagation()
            close(true)
          }}
          onMouseLeave={() => emitHover(null)}
        >
          {menuHeader && <div className="app-select-menu-header">{menuHeader}</div>}
          {options.map((option, index) => (
            <Fragment key={option.value}>
              {option.group && option.group !== options[index - 1]?.group && (
                <div className="app-select-group" role="presentation">{option.group}</div>
              )}
              <button
                id={`${menuId}-option-${index}`}
                type="button"
                role="option"
                aria-selected={option.value === value}
                aria-disabled={option.disabled || undefined}
                disabled={option.disabled}
                tabIndex={-1}
                data-option-index={index}
                data-value={option.value}
                className={`app-select-option${index === active ? ' is-active' : ''}${option.value === value ? ' is-selected' : ''}${option.shortcut ? ' has-shortcut' : ''}`}
                onMouseEnter={() => { if (!option.disabled) { setActive(index); emitHover(option.value) } }}
                onClick={() => { if (!option.disabled) choose(option.value) }}
              >
                <span className="app-select-option-label">{option.label}</span>
                {option.shortcut && <kbd className="app-select-shortcut">{option.shortcut}</kbd>}
              </button>
            </Fragment>
          ))}
        </div>,
        portal,
      )}
    </>
  )
}
