import { useEffect, useId, useRef, useState, type KeyboardEvent as ReactKeyboardEvent } from 'react'
import { AnchoredMenu } from './anchored-menu'

export type EffectsAddItem = {
  value: string
  label: string
  disabled?: boolean
}

/** Figma's "＋" effect picker. A native select popup is drawn by Chromium and
 * cannot end its scroll on a whole row, so the last effect was cut in half at
 * the window edge on Linux (#2984). This menu owns its rows and reuses the
 * shared whole-row bound from the context-menu fix (#2969). */
export function EffectsAddMenu({ items, onChoose, label }: {
  items: readonly EffectsAddItem[]
  onChoose: (value: string) => void
  label: string
}) {
  const trigger = useRef<HTMLButtonElement>(null)
  const menuId = useId()
  const focusEdge = useRef<'first' | 'last'>('first')
  const [anchor, setAnchor] = useState<HTMLButtonElement | null>(null)
  const [open, setOpen] = useState(false)

  useEffect(() => {
    if (!open) return
    const outside = (event: PointerEvent) => {
      const target = event.target
      if (!(target instanceof Element)) return
      if (target.closest('.figma-effects-menu') || trigger.current?.contains(target)) return
      setOpen(false)
    }
    const escape = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return
      event.preventDefault()
      event.stopPropagation()
      setOpen(false)
      trigger.current?.focus({ preventScroll: true })
    }
    document.addEventListener('pointerdown', outside, true)
    document.addEventListener('keydown', escape, true)
    return () => {
      document.removeEventListener('pointerdown', outside, true)
      document.removeEventListener('keydown', escape, true)
    }
  }, [open])

  useEffect(() => {
    if (!open) return
    const menu = document.querySelector<HTMLElement>('.figma-effects-menu')
    const options = menu ? [...menu.querySelectorAll<HTMLButtonElement>('[role="menuitem"]:not(:disabled)')] : []
    const target = focusEdge.current === 'last' ? options.at(-1) : options[0]
    target?.focus({ preventScroll: true })
  }, [open, items])

  const menuKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) return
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
    if (!items.some(item => item.value === value && !item.disabled)) return
    onChoose(value)
    setOpen(false)
    trigger.current?.focus({ preventScroll: true })
  }

  return <>
    <button
      ref={trigger}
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
        if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return
        event.preventDefault()
        openFromTrigger(event.key === 'ArrowUp' ? 'last' : 'first')
      }}
    >＋</button>
    {open && anchor && <AnchoredMenu anchor={anchor} className="figma-effects-menu" prefer="below"
      wholeRows role="menu" label={label} id={menuId} ariaOrientation="vertical" onKeyDown={menuKeyDown}>
      {items.map(item => <button
        key={item.value}
        type="button"
        role="menuitem"
        tabIndex={-1}
        data-effect-kind={item.value}
        disabled={item.disabled}
        onClick={() => choose(item.value)}
      >{item.label}</button>)}
    </AnchoredMenu>}
  </>
}
