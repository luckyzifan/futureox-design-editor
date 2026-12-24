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
import './app-select.css'

type SuggestionPlacement = { left: number; top: number; width: number; maxHeight: number }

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
  onDismiss: () => void
}) {
  const menu = useRef<HTMLDivElement>(null)
  const [placement, setPlacement] = useState<SuggestionPlacement>({ left: 8, top: 8, width: 180, maxHeight: 220 })
  const place = useCallback(() => {
    const rect = anchor?.getBoundingClientRect()
    if (!rect) return
    const viewW = typeof window !== 'undefined' && window.innerWidth > 0 ? window.innerWidth : 1024
    const viewH = typeof window !== 'undefined' && window.innerHeight > 0 ? window.innerHeight : 768
    const margin = 8
    const width = Math.round(Math.min(Math.max(rect.width, 180), Math.max(120, viewW - margin * 2)))
    const belowRoom = viewH - rect.bottom - margin - 4
    const aboveRoom = rect.top - margin - 4
    const maxHeight = Math.max(60, Math.min(220, Math.max(belowRoom, aboveRoom)))
    const opensBelow = belowRoom >= maxHeight || belowRoom >= aboveRoom
    const top = Math.round(opensBelow
      ? Math.min(rect.bottom + 4, viewH - margin - maxHeight)
      : Math.max(margin, rect.top - maxHeight - 4))
    const left = Math.round(Math.max(margin, Math.min(rect.left, viewW - width - margin)))
    setPlacement(previous => (
      previous.left === left && previous.top === top && previous.width === width && previous.maxHeight === maxHeight
        ? previous
        : { left, top, width, maxHeight }
    ))
  }, [anchor])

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
    return () => document.removeEventListener('pointerdown', outside, true)
  }, [anchor, onDismiss])

  const portal = typeof document !== 'undefined'
    ? (anchor?.closest<HTMLElement>('[role="dialog"]') ?? document.body)
    : null
  if (!portal) return null
  return createPortal(
    <div
      ref={menu}
      id={id}
      role="listbox"
      aria-label={ariaLabel}
      aria-labelledby={ariaLabelledBy}
      className="app-select-menu app-suggest-menu"
      style={{ left: placement.left, top: placement.top, width: placement.width, maxHeight: placement.maxHeight }}
      onMouseDown={event => event.preventDefault()}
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

  const close = useCallback(() => {
    setOpen(false)
    setActive(-1)
    setNavigated(false)
  }, [])
  const openMenu = useCallback((withNavigation = false) => {
    if (!suggestions.length) return
    setQuery(input.current?.value ?? '')
    setOpen(true)
    setActive(withNavigation ? 0 : -1)
    setNavigated(withNavigation)
  }, [suggestions.length])
  const applyValue = useCallback((next: string) => {
    const node = input.current
    if (!node) return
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
  }, [close])

  const handleKeyDown = (event: ReactKeyboardEvent<HTMLInputElement>) => {
    if (event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) {
      onKeyDown?.(event)
      return
    }
    if (open && navigated && event.key === 'Enter') {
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
    if (open && event.key === 'Escape') {
      event.preventDefault()
      event.stopPropagation()
      close()
      return
    }
    onKeyDown?.(event)
    if (event.defaultPrevented) return
    if (!suggestions.length) return
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault()
      if (!open) openMenu(true)
      else {
        const delta = event.key === 'ArrowDown' ? 1 : -1
        setActive(previous => {
          if (shown.length === 0) return -1
          const start = previous < 0 ? (delta > 0 ? -1 : 0) : previous
          return (start + delta + shown.length) % shown.length
        })
        setNavigated(true)
      }
    } else if (event.key === 'Home' && open && shown.length) {
      event.preventDefault()
      setActive(0)
      setNavigated(true)
    } else if (event.key === 'End' && open && shown.length) {
      event.preventDefault()
      setActive(shown.length - 1)
      setNavigated(true)
    } else if (event.key === 'Escape') {
      close()
    } else if (event.key === 'Tab' && open) {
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
        aria-expanded={suggestions.length ? open : undefined}
        aria-controls={suggestions.length && open ? menuId : undefined}
        aria-activedescendant={suggestions.length && open && active >= 0 && shown[active] !== undefined ? `${menuId}-option-${active}` : undefined}
        onChange={(event: ChangeEvent<HTMLInputElement>) => {
          onChange?.(event)
          const next = event.currentTarget.value
          setQuery(next)
          if (suggestions.length) {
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
      {open && suggestions.length > 0 && shown.length > 0 && (
        <AppSuggestionMenu
          id={menuId}
          anchor={input.current}
          options={shown}
          active={active}
          selectedValue={query}
          ariaLabel={props['aria-label'] ?? (props['aria-labelledby'] ? undefined : 'Suggestions')}
          ariaLabelledBy={props['aria-labelledby']}
          onChoose={applyValue}
          onActiveChange={index => { setActive(index); setNavigated(true) }}
          onDismiss={close}
        />
      )}
    </>
  )
})
