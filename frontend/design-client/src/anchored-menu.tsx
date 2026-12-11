import { useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { modalTabStops } from './modal-keyboard'
import { interfaceLayoutFromShortcut } from './interface-layout'

/** Same clamp as the tool popover: flip above/below the trigger, then stay inside the viewport. */
export function clampAnchoredMenu(
  anchor: { left: number; top: number; right: number; bottom: number },
  size: { width: number; height: number },
  options?: { prefer?: 'above' | 'below'; margin?: number; viewport?: { width: number; height: number } },
): { left: number; top: number } {
  const margin = options?.margin ?? 8
  const prefer = options?.prefer ?? 'above'
  const viewW = options?.viewport?.width ?? window.innerWidth
  const viewH = options?.viewport?.height ?? window.innerHeight
  const left = Math.max(margin, Math.min(anchor.left, viewW - size.width - margin))
  const above = anchor.top - size.height - margin
  const below = anchor.bottom + margin
  const preferred = prefer === 'below'
    ? (below + size.height <= viewH - margin ? below : above)
    : (above >= margin ? above : below)
  const top = Math.max(margin, Math.min(preferred, viewH - size.height - margin))
  return { left, top }
}

export function AnchoredMenu({
  anchor, className, prefer = 'below', children, role, label, onDismiss,
}: {
  anchor: HTMLElement | null
  className?: string
  prefer?: 'above' | 'below'
  children: ReactNode
  role?: string
  label?: string
  onDismiss?: () => void
}) {
  const menu = useRef<HTMLDivElement>(null)
  const dismiss = useRef(onDismiss)
  dismiss.current = onDismiss
  const ownsKeys = !!onDismiss
  useLayoutEffect(() => {
    const root = menu.current
    if (!root || !ownsKeys) return
    const items = () => modalTabStops(root).filter(item => window.getComputedStyle(item).display !== 'none')
    const focusFirst = () => (items()[0] ?? root).focus({ preventScroll: true })
    focusFirst()
    const key = (event: KeyboardEvent) => {
      if (event.isComposing || event.keyCode === 229 || interfaceLayoutFromShortcut(event)) return
      const target = event.target instanceof Element ? event.target : null
      if (target?.closest('[role="dialog"],[role="alertdialog"],[role="menu"]') && !root.contains(target)) return
      event.stopPropagation()
      if (event.key === 'Escape') {
        event.preventDefault()
        if (event.repeat) return
        dismiss.current?.()
        anchor?.focus({ preventScroll: true })
        return
      }
      if (['Tab', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) {
        event.preventDefault()
        const controls = items()
        if (!controls.length) return
        const index = controls.indexOf(document.activeElement as HTMLElement)
        const back = event.key === 'ArrowUp' || event.key === 'ArrowLeft' || (event.key === 'Tab' && event.shiftKey)
        const next = event.key === 'Home' ? 0 : event.key === 'End' ? controls.length - 1 :
          (index + (back ? -1 : 1) + controls.length) % controls.length
        controls[next].focus()
        return
      }
      if (!target || !root.contains(target) || !['Enter', ' '].includes(event.key)) event.preventDefault()
    }
    window.addEventListener('keydown', key, true)
    return () => window.removeEventListener('keydown', key, true)
  }, [anchor, ownsKeys])
  const [position, setPosition] = useState<{ left: number; top: number } | null>(null)
  useLayoutEffect(() => {
    const place = () => {
      const box = anchor?.getBoundingClientRect()
      const size = menu.current?.getBoundingClientRect()
      if (!box || !size || size.width === 0) return
      const next = clampAnchoredMenu(box, size, { prefer })
      setPosition(old => old?.left === next.left && old?.top === next.top ? old : next)
    }
    place()
    window.addEventListener('resize', place)
    return () => window.removeEventListener('resize', place)
  }, [anchor, prefer, children])
  const box = anchor?.getBoundingClientRect()
  const left = position?.left ?? box?.left ?? 8
  const top = position?.top ?? (box ? box.bottom + 8 : 48)
  return <div ref={menu} className={className} role={role} aria-label={label} tabIndex={ownsKeys ? -1 : undefined}
    style={{ position: 'fixed', zIndex: 810, left, top, visibility: position || box ? 'visible' : 'hidden' }}>{children}</div>
}
