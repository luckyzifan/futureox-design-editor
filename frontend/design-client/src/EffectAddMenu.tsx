import { createPortal } from 'react-dom'
import { useEffect, useRef, useState } from 'react'

export type EffectAddChoice = { value: string; label: string; disabled?: boolean }

/** Figma's effect adder. A native select popup is drawn by the OS and cannot
 * scroll inside the window; at the bottom of the inspector its last rows were
 * clipped. This menu is viewport-clamped and scrolls its own list (#2984). */
export function EffectAddMenu({ label, choices, onChoose }: {
  label: string
  choices: readonly EffectAddChoice[]
  onChoose: (value: string) => void
}) {
  const button = useRef<HTMLButtonElement>(null)
  const menu = useRef<HTMLDivElement>(null)
  const [placement, setPlacement] = useState<{ left: number; top: number; maxHeight: number } | null>(null)
  const open = placement !== null

  useEffect(() => {
    if (!open) return
    const close = (event: Event) => {
      const target = event.target
      if (target instanceof Node && (menu.current?.contains(target) || button.current?.contains(target))) return
      setPlacement(null)
    }
    const escape = (event: KeyboardEvent) => { if (event.key === 'Escape') { event.preventDefault(); setPlacement(null); button.current?.focus() } }
    document.addEventListener('pointerdown', close, true)
    document.addEventListener('keydown', escape)
    return () => {
      document.removeEventListener('pointerdown', close, true)
      document.removeEventListener('keydown', escape)
    }
  }, [open])

  const show = () => {
    const rect = button.current?.getBoundingClientRect()
    if (!rect) return
    const width = 224
    const wanted = Math.min(360, choices.length * 28 + 10)
    const below = window.innerHeight - rect.bottom - 12
    const above = rect.top - 12
    const maxHeight = Math.max(96, Math.min(wanted, Math.max(below, above)))
    const top = Math.max(8, below >= Math.min(wanted, maxHeight) || below >= above
      ? rect.bottom + 4
      : rect.top - maxHeight - 4)
    setPlacement({ left: Math.max(8, Math.min(rect.right - width, window.innerWidth - width - 8)), top, maxHeight })
  }

  return <>
    <button ref={button} type="button" className="figma-effects-add-select" aria-label={label} title={label}
      aria-haspopup="menu" aria-expanded={open}
      onClick={event => { event.stopPropagation(); open ? setPlacement(null) : show() }}>
      ＋
    </button>
    {placement && createPortal(<div ref={menu} className="figma-effects-add-menu" role="menu" aria-label={label}
      style={{ left: placement.left, top: placement.top, maxHeight: placement.maxHeight, overflowY: 'auto' }}>
      {choices.map(choice => <button key={choice.value} type="button" role="menuitem" data-effect-kind={choice.value} disabled={choice.disabled}
        onClick={() => { setPlacement(null); onChoose(choice.value) }}>
        {choice.label}
      </button>)}
    </div>, document.body)}
  </>
}
