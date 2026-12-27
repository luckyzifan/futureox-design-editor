import { Fragment, useEffect, useId, useRef, useState, type KeyboardEvent as ReactKeyboardEvent } from 'react'
import { isCompositionKey, isPlainKey } from './modal-keyboard'
import { AnchoredMenu } from './anchored-menu'

export type EffectsAddItem = {
  value: string
  label: string
  disabled?: boolean
  /** Insert a Figma 126 group divider line before this menu item. */
  separatorBefore?: boolean
}

/** Crisp 14×14 Figma 126 icons for effect menu rows and inspector effect rows.
 * Rendered with aria-hidden="true" so accessible names and item.textContent stay pure text. */
export function EffectKindIcon({ kind }: { kind: string }) {
  switch (kind) {
    case 'shadow':
      return (
        <svg className="figma-effect-kind-icon" width="14" height="14" viewBox="0 0 16 16" fill="none" aria-hidden="true">
          <circle cx="7" cy="7" r="4.25" stroke="currentColor" strokeWidth="1.3" />
          <path d="M10.4 4.4A4.5 4.5 0 0 1 4.4 10.4A4.25 4.25 0 0 0 10.4 4.4Z" fill="currentColor" opacity="0.55" />
          <path d="M5.5 11.4A4.25 4.25 0 0 0 11.4 5.5" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" opacity="0.55" />
        </svg>
      )
    case 'inner-shadow':
      return (
        <svg className="figma-effect-kind-icon" width="14" height="14" viewBox="0 0 16 16" fill="none" aria-hidden="true">
          <circle cx="8" cy="8" r="5" stroke="currentColor" strokeWidth="1.3" />
          <path d="M4.6 5.2A4.1 4.1 0 0 1 10.8 4.6A4.4 4.4 0 0 0 4.6 10.8A4.1 4.1 0 0 1 4.6 5.2Z" fill="currentColor" opacity="0.55" />
        </svg>
      )
    case 'blur':
    case 'gaussian-blur':
      return (
        <svg className="figma-effect-kind-icon" width="14" height="14" viewBox="0 0 16 16" fill="none" aria-hidden="true">
          <circle cx="8" cy="8" r="2.2" fill="currentColor" />
          <circle cx="8" cy="8" r="4.6" stroke="currentColor" strokeWidth="1.2" strokeDasharray="1.6 1.8" opacity="0.7" />
        </svg>
      )
    case 'background-blur':
      return (
        <svg className="figma-effect-kind-icon" width="14" height="14" viewBox="0 0 16 16" fill="none" aria-hidden="true">
          <rect x="2.5" y="2.5" width="11" height="11" rx="2.5" stroke="currentColor" strokeWidth="1.2" />
          <circle cx="6" cy="6" r="1" fill="currentColor" opacity="0.7" />
          <circle cx="10" cy="6" r="1" fill="currentColor" opacity="0.45" />
          <circle cx="8" cy="8.5" r="1" fill="currentColor" opacity="0.85" />
          <circle cx="6" cy="10.5" r="1" fill="currentColor" opacity="0.45" />
          <circle cx="10" cy="10.5" r="1" fill="currentColor" opacity="0.7" />
        </svg>
      )
    case 'glass':
      return (
        <svg className="figma-effect-kind-icon" width="14" height="14" viewBox="0 0 16 16" fill="none" aria-hidden="true">
          <rect x="2.5" y="2.5" width="11" height="11" rx="3" stroke="currentColor" strokeWidth="1.25" />
          <path d="M5 10.5L10.5 5M5.5 6.8L6.8 5.5" stroke="currentColor" strokeWidth="1.2" strokeLinecap="round" opacity="0.75" />
        </svg>
      )
    case 'noise':
      return (
        <svg className="figma-effect-kind-icon" width="14" height="14" viewBox="0 0 16 16" fill="none" aria-hidden="true">
          <circle cx="4" cy="4.5" r="1" fill="currentColor" />
          <circle cx="8.5" cy="3.5" r="0.9" fill="currentColor" opacity="0.7" />
          <circle cx="12" cy="5.5" r="1" fill="currentColor" />
          <circle cx="5.5" cy="8" r="1" fill="currentColor" opacity="0.65" />
          <circle cx="9.5" cy="8.5" r="1.1" fill="currentColor" />
          <circle cx="3.8" cy="11.5" r="0.9" fill="currentColor" opacity="0.75" />
          <circle cx="7.5" cy="12" r="1" fill="currentColor" opacity="0.6" />
          <circle cx="11.8" cy="11" r="1" fill="currentColor" opacity="0.85" />
        </svg>
      )
    case 'texture':
      return (
        <svg className="figma-effect-kind-icon" width="14" height="14" viewBox="0 0 16 16" fill="none" aria-hidden="true">
          <path d="M2.5 6.5L6.5 2.5M2.5 11L11 2.5M5 13.5L13.5 5M9.5 13.5L13.5 9.5" stroke="currentColor" strokeWidth="1.2" strokeLinecap="round" />
        </svg>
      )
    case 'shader':
      return (
        <svg className="figma-effect-kind-icon" width="14" height="14" viewBox="0 0 16 16" fill="none" aria-hidden="true">
          <path d="M5.5 4.5L2.5 8L5.5 11.5M10.5 4.5L13.5 8L10.5 11.5M9 3.5L7 12.5" stroke="currentColor" strokeWidth="1.25" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
      )
    case 'pose':
      return (
        <svg className="figma-effect-kind-icon" width="14" height="14" viewBox="0 0 16 16" fill="none" aria-hidden="true">
          <path d="M8 2.2L13 5V11L8 13.8L3 11V5L8 2.2Z" stroke="currentColor" strokeWidth="1.2" strokeLinejoin="round" />
          <path d="M3 5L8 7.8L13 5M8 7.8V13.8" stroke="currentColor" strokeWidth="1.15" strokeLinejoin="round" />
        </svg>
      )
    case 'perspective':
      return (
        <svg className="figma-effect-kind-icon" width="14" height="14" viewBox="0 0 16 16" fill="none" aria-hidden="true">
          <path d="M4.2 3.2H11.8L13.8 12.8H2.2L4.2 3.2Z" stroke="currentColor" strokeWidth="1.2" strokeLinejoin="round" />
          <path d="M3.4 7.8H12.6M8 3.2V12.8" stroke="currentColor" strokeWidth="1.1" opacity="0.7" />
        </svg>
      )
    default:
      return (
        <svg className="figma-effect-kind-icon" width="14" height="14" viewBox="0 0 16 16" fill="none" aria-hidden="true">
          <circle cx="8" cy="8" r="4.5" stroke="currentColor" strokeWidth="1.25" />
        </svg>
      )
  }
}

/** Figma's "+" effect picker. Uses dark Figma 126 menu styling with icons,
 * group dividers, and full-height expansion (flipping above when near the
 * window bottom while keeping whole-row clipping on ultra-short viewports). */
export function EffectsAddMenu({ items, onChoose, label, disabled = false }: {
  disabled?: boolean
  items: readonly EffectsAddItem[]
  onChoose: (value: string) => void
  label: string
}) {
  const menuRef = useRef<HTMLDivElement>(null)
  const trigger = useRef<HTMLButtonElement>(null)
  const menuId = useId()
  const focusEdge = useRef<'first' | 'last'>('first')
  const [anchor, setAnchor] = useState<HTMLButtonElement | null>(null)
  const [open, setOpen] = useState(false)

  useEffect(() => {
    if (!open) return
    if (disabled) { setOpen(false); return }
    const dismiss = () => setOpen(false)
    const outside = (event: PointerEvent) => {
      const target = event.target
      if (!(target instanceof Element)) return
      if (menuRef.current?.contains(target) || trigger.current?.contains(target)) return
      setOpen(false)
    }
    const escape = (event: KeyboardEvent) => {
      if (event.defaultPrevented || isCompositionKey(event)) return
      if (event.key === 'Tab') { dismiss(); return }
      if (event.key !== 'Escape' || event.ctrlKey || event.metaKey || event.altKey || event.shiftKey) return
      event.preventDefault()
      event.stopPropagation()
      setOpen(false)
      trigger.current?.focus({ preventScroll: true })
    }
    window.addEventListener('blur', dismiss)
    document.addEventListener('pointerdown', outside, true)
    document.addEventListener('keydown', escape, true)
    return () => {
      window.removeEventListener('blur', dismiss)
      document.removeEventListener('pointerdown', outside, true)
      document.removeEventListener('keydown', escape, true)
    }
  }, [open, disabled])

  useEffect(() => {
    if (!open || disabled) return
    const menu = menuRef.current
    if (!menu) return
    const active = document.activeElement
    if (active instanceof HTMLButtonElement && menu.contains(active) && !active.disabled) return
    const options = [...menu.querySelectorAll<HTMLButtonElement>('[role="menuitem"]:not(:disabled)')]
    const target = focusEdge.current === 'last' ? options.at(-1) : options[0]
    target?.focus({ preventScroll: true })
  }, [open, disabled])

  const menuKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    if (!isPlainKey(event) || !['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) return
    event.preventDefault()
    event.stopPropagation()
    const options = [...event.currentTarget.querySelectorAll<HTMLButtonElement>('[role="menuitem"]:not(:disabled)')]
    if (!options.length) return
    const active = options.indexOf(document.activeElement as HTMLButtonElement)
    const next = event.key === 'Home' ? 0 : event.key === 'End' ? options.length - 1
      : active < 0 ? (event.key === 'ArrowDown' ? 0 : options.length - 1)
      : (active + (event.key === 'ArrowDown' ? 1 : -1) + options.length) % options.length
    options[next]?.focus({ preventScroll: true })
  }

  const openFromTrigger = (edge: 'first' | 'last') => {
    focusEdge.current = edge
    setAnchor(trigger.current)
    setOpen(true)
  }

  const choose = (value: string) => {
    if (disabled || !items.some(item => item.value === value && !item.disabled)) return
    onChoose(value)
    setOpen(false)
    trigger.current?.focus({ preventScroll: true })
  }

  return <>
    <button
      ref={trigger}
      disabled={disabled}
      type="button"
      className="figma-effects-add-trigger"
      aria-label={label}
      title={label}
      aria-haspopup="menu"
      aria-expanded={open}
      aria-controls={open ? menuId : undefined}
      onClick={() => {
        focusEdge.current = 'first'
        setAnchor(trigger.current)
        setOpen(value => !value)
      }}
      onKeyDown={event => {
        if (disabled || !isPlainKey(event) || (event.key !== 'ArrowDown' && event.key !== 'ArrowUp')) return
        event.preventDefault()
        openFromTrigger(event.key === 'ArrowUp' ? 'last' : 'first')
      }}
    >＋</button>
    {open && !disabled && anchor && <AnchoredMenu menuRef={menuRef} anchor={anchor} className="figma-effects-menu" prefer="below"
      wholeRows avoidTrigger role="menu" label={label} id={menuId} ariaOrientation="vertical" onKeyDown={menuKeyDown}>
      {items.map((item, idx) => <Fragment key={item.value}>
        {item.separatorBefore && idx > 0 && <div role="separator" className="figma-effects-menu-separator" />}
        <button
          type="button"
          role="menuitem"
          tabIndex={-1}
          data-effect-kind={item.value}
          disabled={item.disabled}
          onClick={() => choose(item.value)}
        >
          <EffectKindIcon kind={item.value} />
          <span>{item.label}</span>
        </button>
      </Fragment>)}
    </AnchoredMenu>}
  </>
}
