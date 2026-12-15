import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEventHandler, type ReactNode } from 'react'
import { wholeRowsHeight } from './menu-rows'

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
  // A downward menu that is taller than the remaining viewport must scroll,
  // never flip up over its own trigger and the header.
  if (prefer === 'below') return { left, top: Math.max(margin, Math.min(below, viewH - 120 - margin)) }
  const preferred = above >= margin ? above : below
  const top = Math.max(margin, Math.min(preferred, viewH - size.height - margin))
  return { left, top }
}

export function AnchoredMenu({
  anchor, className, prefer = 'below', wholeRows = false, children, role, label, onKeyDown,
}: {
  anchor: HTMLElement | null
  className?: string
  prefer?: 'above' | 'below'
  /** Clip a scrolled below-menu to the last whole row instead of a partial one. */
  wholeRows?: boolean
  children: ReactNode
  role?: string
  label?: string
  onKeyDown?: KeyboardEventHandler<HTMLDivElement>
}) {
  const menu = useRef<HTMLDivElement>(null)
  const [position, setPosition] = useState<{ left: number; top: number } | null>(null)
  const [rowBound, setRowBound] = useState<number | null>(null)
  useEffect(() => {
    if (role !== 'menu' || !menu.current) return
    const apply = () => menu.current?.querySelectorAll<HTMLElement>('button:not([role]), a:not([role])')
      .forEach(item => item.setAttribute('role', 'menuitem'))
    apply()
    if (typeof MutationObserver === 'undefined') return
    const observer = new MutationObserver(apply)
    observer.observe(menu.current, { childList: true, subtree: true })
    return () => observer.disconnect()
  }, [role, children])
  useLayoutEffect(() => {
    const place = () => {
      const box = anchor?.getBoundingClientRect()
      const size = menu.current?.getBoundingClientRect()
      if (!box || (box.width === 0 && box.height === 0) || !size || size.width === 0) return
      const next = clampAnchoredMenu(box, size, { prefer })
      setPosition(old => old?.left === next.left && old?.top === next.top ? old : next)
    }
    place()
    window.addEventListener('resize', place)
    document.addEventListener('scroll', place, true)
    return () => {
      window.removeEventListener('resize', place)
      document.removeEventListener('scroll', place, true)
    }
  }, [anchor, prefer, children])
  useLayoutEffect(() => {
    const measure = () => {
      const element = menu.current
      if (!wholeRows || prefer !== 'below' || !position || !element) {
        setRowBound(old => old === null ? old : null)
        return
      }
      const room = Math.max(0, window.innerHeight - position.top - 8)
      if (element.scrollHeight <= room) {
        setRowBound(old => old === null ? old : null)
        return
      }
      const style = window.getComputedStyle(element)
      // `offsetTop` is measured from the padding edge, so the box ends on the
      // row's bottom plus the two borders. Menus using this opt-in keep bottom
      // padding at zero so the next row cannot peek through it (#2984).
      const borderTop = parseFloat(style.borderTopWidth) || 0
      const borderBottom = parseFloat(style.borderBottomWidth) || 0
      const rows = Array.from(element.children, row => row instanceof HTMLElement
        ? { top: row.offsetTop, height: row.offsetHeight }
        : { top: 0, height: 0 })
      if (!rows.some(row => row.height > 0)) {
        setRowBound(old => old === null ? old : null)
        return
      }
      const next = wholeRowsHeight(rows, room - borderTop - borderBottom) + borderTop + borderBottom
      setRowBound(old => old === next ? old : next)
    }
    measure()
    if (!wholeRows || prefer !== 'below' || !position) return
    window.addEventListener('resize', measure)
    return () => window.removeEventListener('resize', measure)
  }, [wholeRows, prefer, position, children])
  const box = anchor?.getBoundingClientRect()
  const hasAnchorBox = !!box && (box.width > 0 || box.height > 0)
  const left = position?.left ?? (hasAnchorBox ? box.left : 8)
  const top = position?.top ?? (hasAnchorBox ? box.bottom + 8 : 48)
  return <div ref={menu} className={className} role={role} aria-label={label} onKeyDown={onKeyDown}
    style={{ position: 'fixed', zIndex: 810, left, top, visibility: position || hasAnchorBox ? 'visible' : 'hidden',
      ...(prefer === 'below' ? {
        maxHeight: rowBound === null ? `calc(100dvh - ${Math.ceil(top)}px - 8px)` : `${rowBound}px`,
        overflowY: 'auto',
      } : {}) }}>{children}</div>
}
