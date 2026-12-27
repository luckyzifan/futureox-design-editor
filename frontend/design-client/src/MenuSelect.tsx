import { Fragment, useCallback, useEffect, useRef, useState, type KeyboardEvent, type MouseEventHandler, type ReactNode } from 'react'
import { ChevronDown } from 'lucide-react'
import { AnchoredMenu } from './anchored-menu'
import { isCompositionKey, isPlainKey, modalOwnsKeyboard, releaseFocusToCanvas } from './modal-keyboard'

export type MenuSelectOption<T extends string = string> = {
  value: T
  label: string
  disabled?: boolean
  group?: string
  italic?: boolean
  overridden?: boolean
}

/**
 * In-app listbox for inspector selects (#3411). Linux's native `<select>`
 * popup is OS-drawn (square, full-row blue highlight) and cannot be styled;
 * this menu keeps the app's rounded menu chrome, clamps inside the viewport
 * and supports keyboard selection.
 */
export function MenuSelect<T extends string>({
  label,
  value,
  options,
  onChange,
  disabled = false,
  testId,
  className,
  triggerContent,
  title,
  onOpenChange,
  onMenuMouseOver,
  onMenuMouseOut,
}: {
  label: string
  value: T
  options: readonly MenuSelectOption<T>[]
  onChange: (value: T) => void
  disabled?: boolean
  testId?: string
  className?: string
  triggerContent?: ReactNode
  title?: string
  onOpenChange?: (open: boolean) => void
  onMenuMouseOver?: MouseEventHandler<HTMLDivElement>
  onMenuMouseOut?: MouseEventHandler<HTMLDivElement>
}) {
  const trigger = useRef<HTMLButtonElement>(null)
  const activeOption = useRef<HTMLButtonElement>(null)
  const released = useRef(false)
  const openChange = useRef(onOpenChange)
  openChange.current = onOpenChange
  const [anchor, setAnchor] = useState<HTMLButtonElement | null>(null)
  const [open, setOpen] = useState(false)
  const [active, setActive] = useState(0)
  const selectedIndex = Math.max(0, options.findIndex(option => option.value === value))
  const selected = options.find(option => option.value === value)

  const enabledIndex = (from: number, step: 1 | -1) => {
    const count = options.length
    if (!count) return -1
    let index = from
    for (let tries = 0; tries < count; tries++) {
      index = (index + step + count) % count
      if (!options[index]?.disabled) return index
    }
    return -1
  }
  const firstEnabled = () => options.findIndex(option => !option.disabled)
  const lastEnabled = () => {
    for (let index = options.length - 1; index >= 0; index--) if (!options[index]?.disabled) return index
    return -1
  }
  const show = (start?: number) => {
    if (disabled || !options.length) return
    const index = start !== undefined && start >= 0 && !options[start]?.disabled
      ? start : options[selectedIndex]?.disabled ? firstEnabled() : selectedIndex
    setActive(Math.max(0, index))
    released.current = false
    setAnchor(trigger.current)
    setOpen(true)
    openChange.current?.(true)
  }
  const close = useCallback((restoreFocus = false) => {
    released.current = true
    setOpen(false)
    setAnchor(null)
    openChange.current?.(false)
    if (restoreFocus) trigger.current?.focus({ preventScroll: true })
  }, [])
  const choose = (option: MenuSelectOption<T> | undefined) => {
    if (disabled || !option || option.disabled) return
    close(true)
    if (option.value !== value) onChange(option.value)
  }

  useEffect(() => {
    if (!open) return
    if (disabled) { close(); return }
    const dismiss = () => close()
    const outside = (event: PointerEvent) => {
      const target = event.target
      if (!(target instanceof Element)) return
      if (activeOption.current?.closest('.menu-select-menu')?.contains(target) || trigger.current?.contains(target)) return
      close()
    }
    window.addEventListener('blur', dismiss)
    document.addEventListener('pointerdown', outside, true)
    return () => {
      window.removeEventListener('blur', dismiss)
      document.removeEventListener('pointerdown', outside, true)
    }
  }, [open, disabled, close])

  useEffect(() => {
    if (!open || disabled) return
    const option = activeOption.current
    option?.focus({ preventScroll: true })
    option?.scrollIntoView?.({ block: 'nearest' })
  }, [open, active, disabled])

  const onMenuKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (disabled || event.defaultPrevented || isCompositionKey(event.nativeEvent)) return
    if (event.key === 'Tab' && !event.ctrlKey && !event.metaKey && !event.altKey) {
      close(false)
      return
    }
    if (!isPlainKey(event)) return
    if (event.key === 'Escape') {
      event.preventDefault()
      event.stopPropagation()
      close(true)
    } else if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault()
      event.stopPropagation()
      const next = enabledIndex(active, event.key === 'ArrowDown' ? 1 : -1)
      if (next >= 0) setActive(next)
    } else if (event.key === 'Home' || event.key === 'End') {
      event.preventDefault()
      event.stopPropagation()
      const next = event.key === 'Home' ? firstEnabled() : lastEnabled()
      if (next >= 0) setActive(next)
    } else if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault()
      event.stopPropagation()
      choose(options[active])
    }
  }

  return <>
    <button
      ref={trigger}
      type="button"
      className={className ? `menu-select-trigger ${className}` : 'menu-select-trigger'}
      aria-label={label}
      title={title}
      aria-haspopup="listbox"
      aria-expanded={open}
      data-testid={testId}
      data-value={value}
      disabled={disabled}
      onClick={() => {
        if (open) close(false)
        else show()
      }}
      onBlur={() => { released.current = false }}
      onKeyDown={event => {
        if (disabled || !isPlainKey(event)) return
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
          if (open) {
            const next = enabledIndex(active, event.key === 'ArrowDown' ? 1 : -1)
            if (next >= 0) setActive(next)
          } else {
            show(event.key === 'ArrowDown' ? (options[selectedIndex]?.disabled ? firstEnabled() : selectedIndex) : lastEnabled())
          }
        } else if (event.key === 'Escape' && open) {
          event.preventDefault()
          event.stopPropagation()
          close(true)
        }
      }}
    >
      {triggerContent ?? <>
        <span className="menu-select-value" data-overridden={selected?.overridden ? 'true' : undefined}
          style={selected?.italic ? { fontStyle: 'italic' } : undefined}>{selected?.label ?? ''}</span>
        <ChevronDown size={12} aria-hidden="true" className="menu-select-chevron" />
      </>}
    </button>
    {open && anchor && <AnchoredMenu anchor={anchor} className="menu-select-menu" prefer="below" avoidTrigger
      role="listbox" label={label} onKeyDown={onMenuKeyDown} onMouseOver={onMenuMouseOver} onMouseOut={onMenuMouseOut}>
      {options.map((option, index) => <Fragment key={option.value}>
        {option.group && option.group !== options[index - 1]?.group && (
          <div className="menu-select-group" role="presentation">{option.group}</div>
        )}
        <button
          type="button"
          ref={index === active ? activeOption : undefined}
          role="option"
          data-option-index={index}
          data-value={option.value}
          data-overridden={option.overridden ? 'true' : undefined}
          aria-selected={option.value === value}
          disabled={option.disabled}
          tabIndex={index === active ? 0 : -1}
          className={index === active ? 'is-active' : undefined}
          style={option.italic ? { fontStyle: 'italic' } : undefined}
          onMouseEnter={() => { if (!option.disabled) setActive(index) }}
          onClick={() => choose(option)}
        >{option.label}</button>
      </Fragment>)}
    </AnchoredMenu>}
  </>
}
