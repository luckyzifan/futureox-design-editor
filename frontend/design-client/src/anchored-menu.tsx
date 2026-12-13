import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEventHandler, type ReactNode } from 'react'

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
  anchor, className, prefer = 'below', children, role, label, onKeyDown,
}: {
  anchor: HTMLElement | null
  className?: string
  prefer?: 'above' | 'below'
  children: ReactNode
  role?: string
  label?: string
  onKeyDown?: KeyboardEventHandler<HTMLDivElement>
}) {
  const menu = useRef<HTMLDivElement>(null)
  const [position, setPosition] = useState<{ left: number; top: number } | null>(null)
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
  const box = anchor?.getBoundingClientRect()
  const hasAnchorBox = !!box && (box.width > 0 || box.height > 0)
  const left = position?.left ?? (hasAnchorBox ? box.left : 8)
  const top = position?.top ?? (hasAnchorBox ? box.bottom + 8 : 48)
  return <div ref={menu} className={className} role={role} aria-label={label} onKeyDown={onKeyDown}
    style={{ position: 'fixed', zIndex: 810, left, top, visibility: position || hasAnchorBox ? 'visible' : 'hidden',
      ...(prefer === 'below' ? { maxHeight: `calc(100dvh - ${Math.ceil(top)}px - 8px)`, overflowY: 'auto' } : {}) }}>{children}</div>
}
