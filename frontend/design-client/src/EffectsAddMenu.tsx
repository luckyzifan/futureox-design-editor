import { useEffect, useRef, useState } from 'react'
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
      onClick={() => {
        setAnchor(trigger.current)
        setOpen(value => !value)
      }}
    >＋</button>
    {open && anchor && <AnchoredMenu anchor={anchor} className="figma-effects-menu" prefer="below"
      wholeRows role="menu" label={label}>
      {items.map(item => <button
        key={item.value}
        type="button"
        role="menuitem"
        data-effect-kind={item.value}
        disabled={item.disabled}
        onClick={() => choose(item.value)}
      >{item.label}</button>)}
    </AnchoredMenu>}
  </>
}
