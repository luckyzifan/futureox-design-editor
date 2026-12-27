import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEventHandler, type MouseEventHandler, type ReactNode } from 'react'
import { MIN_ROW_MENU_HEIGHT, wholeRowsHeight } from './menu-rows'
import { menuPlacementScale } from './menu-placement-scale'

/**
 * Place a menu against its trigger. Default menus open above and flip below when
 * they do not fit. Menus that prefer "below" stay under their trigger row, may
 * slide up to fit, and report the `maxHeight` they can scroll in - never a fixed
 * reservation of the viewport (#3098). All coordinates are visual viewport
 * pixels; `uiScale` is the body portal's CSS scale and converts the returned
 * `maxHeight` into the menu's unscaled layout pixels (#4725). With
 * `avoidTrigger`, a below-menu keeps to the room above or below the trigger
 * and scrolls there instead of covering its trigger (#4751).
 */
export function clampAnchoredMenu(
  anchor: { left: number; top: number; right: number; bottom: number },
  size: { width: number; height: number },
  options?: { prefer?: 'above' | 'below'; margin?: number; viewport?: { width: number; height: number }; uiScale?: number; avoidTrigger?: boolean },
): { left: number; top: number; maxHeight: number } {
  const margin = options?.margin ?? 8
  const prefer = options?.prefer ?? 'above'
  const uiScale = options?.uiScale ?? 1
  const viewW = options?.viewport?.width ?? window.innerWidth
  const viewH = options?.viewport?.height ?? window.innerHeight
  const left = Math.max(margin, Math.min(anchor.left, viewW - size.width - margin))
  if (prefer === 'below' && options?.avoidTrigger) {
    const belowTop = anchor.bottom + margin
    const belowRoom = Math.max(0, viewH - margin - belowTop)
    const aboveBottom = anchor.top - margin
    const aboveRoom = Math.max(0, aboveBottom - margin)
    const fitsBelow = size.height <= belowRoom
    const fitsAbove = size.height <= aboveRoom
    if (fitsBelow || (!fitsAbove && belowRoom >= aboveRoom)) {
      return { left, top: belowTop, maxHeight: belowRoom / uiScale }
    }
    return {
      left,
      top: Math.max(margin, aboveBottom - Math.min(size.height, aboveRoom)),
      maxHeight: aboveRoom / uiScale,
    }
  }
  const above = anchor.top - size.height - margin
  const below = anchor.bottom + margin
  const room = Math.max(0, viewH - 2 * margin)
  // A downward menu stays under its trigger row, but it may not run past the
  // viewport: clamp it to the room it actually has and let the caller scroll the
  // overflow. The previous fixed 120px reservation let tall menus (the page
  // menu is ~240px) still overflow the bottom edge with no scrolling (#3098).
  const top = prefer === 'below'
    ? Math.max(margin, Math.min(below, viewH - margin - Math.min(size.height, room)))
    : Math.max(margin, Math.min(above >= margin ? above : below, viewH - size.height - margin))
  return { left, top, maxHeight: Math.max(0, viewH - top - margin) / uiScale }
}

export function AnchoredMenu({
  anchor, menuRef, className, prefer = 'below', wholeRows = false, avoidTrigger = false, children, role, label, onKeyDown, onMouseOver, onMouseOut, id, ariaOrientation, dataUiMode, dataTestId,
}: {
  anchor: HTMLElement | null
  menuRef?: React.RefObject<HTMLDivElement | null>
  className?: string
  prefer?: 'above' | 'below'
  /** Clip a scrolled below-menu to the last whole row instead of a partial one. */
  wholeRows?: boolean
  /** Bound the menu to the space above or below the trigger; never overlap it. */
  avoidTrigger?: boolean
  children: ReactNode
  role?: string
  label?: string
  onKeyDown?: KeyboardEventHandler<HTMLDivElement>
  onMouseOver?: MouseEventHandler<HTMLDivElement>
  onMouseOut?: MouseEventHandler<HTMLDivElement>
  id?: string
  ariaOrientation?: 'vertical' | 'horizontal'
  dataUiMode?: 'figma' | 'sketch'
  dataTestId?: string
}) {
  const localMenu = useRef<HTMLDivElement>(null)
  const menu = menuRef ?? localMenu
  /** Visual viewport pixels from the anchor clamp; `scale`/`zoom` record how the
   * styles.css interface scale reaches this menu so the render converts each
   * applied length into the menu's own layout pixels (#4725). */
  const [position, setPosition] = useState<{ left: number; top: number; maxHeight: number; scale: number; zoom: boolean } | null>(null)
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
      const element = menu.current
      const box = anchor?.getBoundingClientRect()
      const size = element?.getBoundingClientRect()
      if (!element || !box || (box.width === 0 && box.height === 0) || !size || size.width === 0) return
      // A body portal scales the rendered menu around its top-left anchor, a
      // zoomed shell host scales every CSS length. Rects stay visual either
      // way; content metrics and height floors convert to visual once (#4725).
      const { scale, zoom } = menuPlacementScale(element, null)
      const naturalHeight = element.clientHeight > 0
        ? Math.max(size.height, element.scrollHeight * scale + Math.max(0, size.height - element.clientHeight * scale))
        : size.height
      // The effects menu scrolls below its trigger in whole rows. Only slide
      // it over the trigger if there is too little space for that scroll box.
      const margin = 8
      const height = wholeRows && !avoidTrigger && prefer === 'below'
        ? Math.min(naturalHeight, Math.max(MIN_ROW_MENU_HEIGHT * scale, window.innerHeight - box.bottom - 2 * margin))
        : naturalHeight
      const next = clampAnchoredMenu(box, { width: size.width, height }, { prefer, margin, avoidTrigger })
      setPosition(old => old?.left === next.left && old?.top === next.top && old?.maxHeight === next.maxHeight && old?.scale === scale && old?.zoom === zoom ? old
        : { ...next, scale, zoom })
    }
    place()
    window.addEventListener('resize', place)
    document.addEventListener('scroll', place, true)
    return () => {
      window.removeEventListener('resize', place)
      document.removeEventListener('scroll', place, true)
    }
  }, [anchor, prefer, children, wholeRows, avoidTrigger])
  useLayoutEffect(() => {
    const measure = () => {
      const element = menu.current
      if (!wholeRows || prefer !== 'below' || !position || !element) {
        setRowBound(old => old === null ? old : null)
        return
      }
      const room = Math.max(0, Math.min(position.maxHeight, window.innerHeight - position.top - 8) / position.scale)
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
      const contentRoom = room - borderTop - borderBottom
      // The 160px minimum does not fit any whole number of 28px effect rows:
      // a short viewport stopped the scroll box on half of the Noise row (#3286). Use
      // the last whole row whenever one fits, and keep the old floor only when
      // not even a single row fits.
      const wholeRoom = wholeRowsHeight(rows, contentRoom, 0)
      const bounded = wholeRoom > 0 ? wholeRoom : wholeRowsHeight(rows, contentRoom)
      const next = Math.min(room, bounded + borderTop + borderBottom)
      setRowBound(old => old === next ? old : next)
    }
    measure()
    if (!wholeRows || prefer !== 'below' || !position) return
    window.addEventListener('resize', measure)
    return () => window.removeEventListener('resize', measure)
  }, [wholeRows, prefer, position, children])
  const box = anchor?.getBoundingClientRect()
  const hasAnchorBox = !!box && (box.width > 0 || box.height > 0)
  // Stored clamps are visual pixels: a body portal keeps top-left coordinates
  // while a zoomed host divides them, and every applied length divides by the
  // scale to land on the menu's layout pixels (#4725).
  const left = position ? (position.zoom ? position.left / position.scale : position.left) : (hasAnchorBox ? box.left : 8)
  const top = position ? (position.zoom ? position.top / position.scale : position.top) : (hasAnchorBox ? box.bottom + 8 : 48)
  return <div ref={menu} id={id} className={className} data-ui-mode={dataUiMode} data-testid={dataTestId} role={role} aria-label={label} aria-orientation={ariaOrientation} onKeyDown={onKeyDown}
    onMouseOver={onMouseOver} onMouseOut={onMouseOut}
    style={{ position: 'fixed', zIndex: 810, left, top, visibility: position || hasAnchorBox ? 'visible' : 'hidden',
      maxHeight: rowBound ?? (position ? position.maxHeight / position.scale : prefer === 'below' && typeof window !== 'undefined' ? Math.max(0, window.innerHeight - top - 8) : undefined),
      overflowY: 'auto' }}>{children}</div>
}
