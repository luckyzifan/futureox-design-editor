import {
  forwardRef,
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ChangeEvent,
  type InputHTMLAttributes,
  type KeyboardEvent as ReactKeyboardEvent,
  type Ref,
} from 'react'
import { createPortal } from 'react-dom'
import { useInterfaceText } from './interface-preference'
import { menuPlacementScale } from './menu-placement-scale'
import './app-select.css'

type SuggestionPlacement = { left: number; top: number; width: number; maxHeight: number }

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

function assignRef<T>(ref: Ref<T> | undefined, value: T | null) {
  if (typeof ref === 'function') ref(value)
  else if (ref && typeof ref === 'object') (ref as { current: T | null }).current = value
}

/**
 * App-owned suggestion listbox shared by editable text inputs. Native
 * <datalist> popups are OS-drawn (and can expose native autofill chrome), so
 * the input keeps its own ARIA combobox/listbox relationship instead.
 */
export function AppSuggestionMenu({
  id,
  anchor,
  options,
  active,
  selectedValue,
  ariaLabel,
  ariaLabelledBy,
  onChoose,
  onActiveChange,
  onHoverLeave,
  onDismiss,
}: {
  id: string
  anchor: HTMLElement | null
  options: readonly string[]
  active: number
  selectedValue?: string
  ariaLabel?: string
  ariaLabelledBy?: string
  onChoose: (value: string) => void
  onActiveChange: (index: number) => void
  onHoverLeave?: () => void
  onDismiss: () => void
}) {
  const text = useInterfaceText()
  const menu = useRef<HTMLDivElement>(null)
  const portal = typeof document !== 'undefined'
    ? (anchor?.closest<HTMLElement>('[role="dialog"]') ?? document.body)
    : null
  const [placement, setPlacement] = useState<SuggestionPlacement>({ left: 8, top: 8, width: 180, maxHeight: 220 })
  const place = useCallback(() => {
    if (!anchor) return
    const rect = anchor.getBoundingClientRect()
    const viewW = typeof window !== 'undefined' && window.innerWidth > 0 ? window.innerWidth : 1024
    const viewH = typeof window !== 'undefined' && window.innerHeight > 0 ? window.innerHeight : 768
    const margin = 8
    const menuEl = menu.current
    const { scale, zoom } = menuPlacementScale(menuEl, portal)
    const width = Math.round(Math.min(
      Math.max(rect.width, 180 * scale),
      Math.max(120, viewW - margin * 2),
    ))
    const scaled = (value: number) => zoom ? value / scale : value
    const layoutWidth = width / scale
    if (menuEl) menuEl.style.width = `${layoutWidth}px`
    const bounds = scrollBounds(anchor)
    const boundTop = Math.max(margin, bounds ? bounds.top : 0)
    const boundBottom = Math.min(viewH - margin, bounds ? bounds.bottom : viewH)
    const contentHeight = menuEl && menuEl.scrollHeight > 0 ? (menuEl.scrollHeight + 2) * scale : 0
    const wanted = Math.min(220 * scale, Math.max((options.length * 30 + 10) * scale, contentHeight))
    const belowRoom = boundBottom - rect.bottom - 4
    const aboveRoom = rect.top - boundTop - 4
    const maxHeight = Math.max(60 * scale, Math.min(wanted, Math.max(belowRoom, aboveRoom), boundBottom - boundTop))
    const opensBelow = belowRoom >= Math.min(wanted, maxHeight) || belowRoom >= aboveRoom
    const usedHeight = Math.min(wanted, maxHeight)
    const wantedTop = opensBelow ? rect.bottom + 4 : rect.top - usedHeight - 4
    const top = Math.round(Math.min(Math.max(wantedTop, boundTop), Math.max(boundTop, boundBottom - usedHeight)))
    const left = Math.round(Math.max(margin, Math.min(rect.left, viewW - width - margin)))
    const clean = (value: number) => Number(value.toFixed(4))
    const next = {
      left: clean(scaled(left)),
      top: clean(scaled(top)),
      width: clean(layoutWidth),
      maxHeight: clean(maxHeight / scale),
    }
    setPlacement(previous => (
      previous.left === next.left && previous.top === next.top && previous.width === next.width && previous.maxHeight === next.maxHeight
        ? previous
        : next
    ))
  }, [anchor, options.length, portal])

  useLayoutEffect(() => {
    place()
    const onResize = () => place()
    window.addEventListener('resize', onResize)
    window.addEventListener('scroll', onResize, true)
    return () => {
      window.removeEventListener('resize', onResize)
      window.removeEventListener('scroll', onResize, true)
    }
  }, [place])

  useEffect(() => {
    menu.current?.querySelector<HTMLElement>(`[data-option-index="${active}"]`)?.scrollIntoView?.({ block: 'nearest' })
  }, [active])

  useEffect(() => {
    const outside = (event: Event) => {
      const target = event.target
      if (target instanceof Node && (anchor?.contains(target) || menu.current?.contains(target))) return
      onDismiss()
    }
    document.addEventListener('pointerdown', outside, true)
    window.addEventListener('blur', onDismiss)
    return () => {
      document.removeEventListener('pointerdown', outside, true)
      window.removeEventListener('blur', onDismiss)
    }
  }, [anchor, onDismiss])

  if (!portal) return null
  return createPortal(
    <div
      ref={menu}
      id={id}
      role="listbox"
      aria-label={ariaLabel ?? (ariaLabelledBy ? undefined : text.inputSuggestions)}
      aria-labelledby={ariaLabelledBy}
      className="app-select-menu app-suggest-menu"
      style={{ left: placement.left, top: placement.top, width: placement.width, maxHeight: placement.maxHeight }}
      onMouseDown={event => event.preventDefault()}
      onMouseLeave={() => onHoverLeave?.()}
    >
      {options.map((option, index) => (
        <button
          key={`${index}:${option}`}
          id={`${id}-option-${index}`}
          type="button"
          role="option"
          aria-selected={option === selectedValue}
          tabIndex={-1}
          data-option-index={index}
          data-value={option}
          className={`app-select-option${index === active ? ' is-active' : ''}${option === selectedValue ? ' is-selected' : ''}`}
          onMouseEnter={() => onActiveChange(index)}
          onClick={() => onChoose(option)}
        >
          <span className="app-select-option-label">{option}</span>
        </button>
      ))}
    </div>,
    portal,
  )
}

export type AppSuggestionInputProps = Omit<InputHTMLAttributes<HTMLInputElement>, 'list'> & {
  suggestions: readonly string[]
}

/**
 * Text input with an app-owned suggestion popup. It intentionally omits the
 * native `list` attribute and `<datalist>` element so Chromium/Electron never
 * opens the OS autofill list.
 */
export const AppSuggestionInput = forwardRef<HTMLInputElement, AppSuggestionInputProps>(function AppSuggestionInput({
  suggestions,
  value,
  defaultValue,
  onChange,
  onKeyDown,
  onFocus,
  onBlur,
  onClick,
  ...props
}, forwardedRef) {
  const menuId = useId()
  const input = useRef<HTMLInputElement | null>(null)
  const setInputRef = useCallback((node: HTMLInputElement | null) => {
    input.current = node
    assignRef(forwardedRef, node)
  }, [forwardedRef])
  const [open, setOpen] = useState(false)
  const [query, setQuery] = useState(() => String(value ?? defaultValue ?? ''))
  const [active, setActive] = useState(-1)
  const [navigated, setNavigated] = useState(false)
  useEffect(() => {
    if (value !== undefined) setQuery(String(value))
  }, [value])
  useEffect(() => {
    if (value === undefined && defaultValue !== undefined) setQuery(String(defaultValue))
  }, [defaultValue, value])
  const normalized = query.trim().toLowerCase()
  const shown = useMemo(() => {
    const seen = new Set<string>()
    return suggestions.filter(option => {
      if (seen.has(option)) return false
      seen.add(option)
      return !normalized || option.toLowerCase().includes(normalized)
    })
  }, [normalized, suggestions])

  const isOpen = open && !props.readOnly && !props.disabled && suggestions.length > 0 && shown.length > 0
  const close = useCallback(() => {
    setOpen(false)
    setActive(-1)
    setNavigated(false)
  }, [])
  useEffect(() => {
    if (open && (props.disabled || props.readOnly || !suggestions.length)) close()
  }, [open, props.disabled, props.readOnly, suggestions.length, close])
  const openMenu = useCallback((withNavigation = false) => {
    if (props.readOnly || props.disabled || !suggestions.length) return
    setQuery(input.current?.value ?? '')
    setOpen(true)
    setActive(withNavigation ? 0 : -1)
    setNavigated(withNavigation)
  }, [props.disabled, props.readOnly, suggestions.length])
  const applyValue = useCallback((next: string) => {
    const node = input.current
    if (!node || props.readOnly || props.disabled) return
    const view = node.ownerDocument?.defaultView
    const setter = view?.HTMLInputElement
      ? Object.getOwnPropertyDescriptor(view.HTMLInputElement.prototype, 'value')?.set
      : undefined
    if (setter) setter.call(node, next)
    else node.value = next
    node.dispatchEvent(new Event('input', { bubbles: true }))
    setQuery(next)
    close()
    node.focus({ preventScroll: true })
  }, [close, props.disabled, props.readOnly])

  const handleKeyDown = (event: ReactKeyboardEvent<HTMLInputElement>) => {
    if (event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) {
      onKeyDown?.(event)
      return
    }
    const plain = !event.ctrlKey && !event.metaKey && !event.altKey && !event.shiftKey
    if (isOpen && navigated && plain && event.key === 'Enter') {
      const option = shown[active]
      if (option !== undefined) {
        applyValue(option)
        // Let the owner observe the committed value (DraftInput/Sketch pills
        // commit on Enter) and prevent an implicit form submit otherwise.
        onKeyDown?.(event)
        if (!event.defaultPrevented) {
          event.preventDefault()
          event.stopPropagation()
        }
        return
      }
    }
    if (isOpen && plain && event.key === 'Escape') {
      event.preventDefault()
      event.stopPropagation()
      close()
      return
    }
    onKeyDown?.(event)
    if (event.defaultPrevented) return
    if (props.readOnly || props.disabled || !suggestions.length) return
    if (event.key === 'Tab' && open && !event.ctrlKey && !event.metaKey && !event.altKey) {
      close()
      return
    }
    if (!plain) return
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault()
      if (!isOpen) openMenu(true)
      else {
        const delta = event.key === 'ArrowDown' ? 1 : -1
        setActive(previous => {
          if (shown.length === 0) return -1
          const start = previous < 0 ? (delta > 0 ? -1 : 0) : previous
          return (start + delta + shown.length) % shown.length
        })
        setNavigated(true)
      }
    } else if (event.key === 'Home' && isOpen && shown.length) {
      event.preventDefault()
      setActive(0)
      setNavigated(true)
    } else if (event.key === 'End' && isOpen && shown.length) {
      event.preventDefault()
      setActive(shown.length - 1)
      setNavigated(true)
    } else if (event.key === 'Escape') {
      close()
    }
  }

  return (
    <>
      <input
        {...props}
        ref={setInputRef}
        value={value}
        defaultValue={defaultValue}
        role={suggestions.length ? 'combobox' : undefined}
        aria-autocomplete={suggestions.length ? 'list' : undefined}
        aria-expanded={suggestions.length ? isOpen : undefined}
        aria-controls={isOpen ? menuId : undefined}
        aria-activedescendant={isOpen && active >= 0 && shown[active] !== undefined ? `${menuId}-option-${active}` : undefined}
        onChange={(event: ChangeEvent<HTMLInputElement>) => {
          onChange?.(event)
          const next = event.currentTarget.value
          setQuery(next)
          if (!props.readOnly && !props.disabled && suggestions.length) {
            setOpen(true)
            setActive(-1)
            setNavigated(false)
          }
        }}
        onFocus={event => { onFocus?.(event) }}
        onBlur={event => { onBlur?.(event); close() }}
        onClick={event => { onClick?.(event); openMenu(false) }}
        onKeyDown={handleKeyDown}
      />
      {isOpen && (
        <AppSuggestionMenu
          id={menuId}
          anchor={input.current}
          options={shown}
          active={active}
          selectedValue={query}
          ariaLabel={props['aria-label']}
          ariaLabelledBy={props['aria-labelledby']}
          onChoose={applyValue}
          onActiveChange={index => { setActive(index); setNavigated(true) }}
          onHoverLeave={() => { setActive(-1); setNavigated(false) }}
          onDismiss={close}
        />
      )}
    </>
  )
})
