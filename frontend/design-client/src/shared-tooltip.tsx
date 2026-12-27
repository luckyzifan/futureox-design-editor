import { useEffect, useId, useLayoutEffect, useRef, useState, type CSSProperties, type Ref } from 'react'
import { createPortal } from 'react-dom'

/** Split a trailing shortcut annotation from tooltip copy. Native `title`
 * strings like `Code block (B)` or `Undo (⌘Z)` keep their label and surface the
 * shortcut as a `<kbd>` capsule instead of plain text. */
export function tooltipParts(text: string): { label: string; shortcut?: string } {
  const trimmed = text.trim()
  const match = /^(.*?)\s*[（(]([^()（）]{1,24})[)）]$/.exec(trimmed)
  if (!match || !match[1].trim()) return { label: trimmed }
  const shortcut = match[2].trim()
  if (!/(?:[⌘⌥⇧⌃]|Mod|Cmd|Ctrl|Alt|Shift|Option|Backspace|Delete|Return|Enter|Escape|Esc|Tab|Space|F\d+|[←→↑↓]|\b[A-Z0-9]\b|\+)/.test(shortcut)) {
    return { label: trimmed }
  }
  return { label: match[1].trim(), shortcut }
}

export function TooltipBubble({ text, className = 'toolbar-tooltip', id, style, bubbleRef }: {
  text: string
  className?: string
  id?: string
  style?: CSSProperties
  bubbleRef?: Ref<HTMLDivElement>
}) {
  const { label, shortcut } = tooltipParts(text)
  return <div ref={bubbleRef} id={id} role="tooltip" className={`${className} shared-tooltip`} style={style}>
    <span>{label}</span>
    {shortcut && <kbd>{shortcut}</kbd>}
  </div>
}

const CANDIDATE = [
  'button',
  '[role="button"]',
  '[role="menuitem"]',
  '[role="menuitemcheckbox"]',
  '[role="menuitemradio"]',
  '[role="tab"]',
  '[role="switch"]',
  '[role="option"]',
  'summary',
  'a[href]',
  'input:not([type="hidden"])',
  'select',
  'textarea',
  '[data-tooltip]',
].join(',')

/** Controls that already use the design-toolbar tooltip keep that lifecycle.
 * Everything else may be upgraded from its native title here. */
function eligible(element: Element | null): HTMLElement | null {
  const target = element?.closest<HTMLElement>(CANDIDATE)
  if (!target || target.closest('.floating-toolbar,[data-shared-tooltip-ignore]')) return null
  if (target.matches(':disabled,[aria-disabled="true"]')) return null
  if (target.getAttribute('aria-expanded') === 'true') return null
  return target
}

function tooltipText(element: HTMLElement): string {
  const stored = element.dataset.sharedTooltipTitle
  const text = element.dataset.tooltip ?? stored ?? element.getAttribute('title') ?? ''
  return text.trim()
}

type Hint = { anchor: HTMLElement; text: string }
type TooltipRect = { left: number; top: number; right: number; bottom: number; width: number; height: number }

const delayMs = 420
const TOOLTIP_GAP = 8
export const TOOLTIP_OBSTACLES = '.import-notice, .source-compatibility-card'

/** Place a non-interactive tooltip near its anchor without covering a visible
 * import compatibility banner. Returns null when no viewport-safe position
 * avoids every banner (the caller hides the tooltip instead of obscuring it). */
export function sharedTooltipPosition(input: {
  anchor: TooltipRect
  bubbleWidth: number
  bubbleHeight: number
  viewportWidth: number
  viewportHeight: number
  obstacles?: readonly TooltipRect[]
}): { left: number; top: number } | null {
  const { anchor, bubbleWidth: width, bubbleHeight: height, viewportWidth, viewportHeight } = input
  const gap = TOOLTIP_GAP
  const clampLeft = (value: number) => Math.max(gap, Math.min(value, Math.max(gap, viewportWidth - width - gap)))
  const clampTop = (value: number) => Math.max(gap, Math.min(value, Math.max(gap, viewportHeight - height - gap)))
  const left = clampLeft(anchor.left + (anchor.width - width) / 2)
  const preferredTop = anchor.top - height - gap
  const top = clampTop(preferredTop >= gap ? preferredTop : anchor.bottom + gap)
  const obstacles = (input.obstacles ?? []).filter(rect => rect.width > 0 && rect.height > 0)
  if (!obstacles.length) return { left, top }
  const intersects = (candidateLeft: number, candidateTop: number) =>
    obstacles.some(rect => candidateLeft < rect.right && candidateLeft + width > rect.left &&
      candidateTop < rect.bottom && candidateTop + height > rect.top)
  const fits = (candidateLeft: number, candidateTop: number) =>
    candidateLeft >= gap && candidateTop >= gap &&
    candidateLeft + width <= viewportWidth - gap && candidateTop + height <= viewportHeight - gap
  const accept = (candidateLeft: number, candidateTop: number) =>
    fits(candidateLeft, candidateTop) && !intersects(candidateLeft, candidateTop)
  if (accept(left, top)) return { left, top }
  const candidates = obstacles.flatMap(rect => [
    { left, top: rect.bottom + gap },
    { left, top: rect.top - height - gap },
    { left: rect.right + gap, top },
    { left: rect.left - width - gap, top },
  ])
  for (const candidate of candidates) {
    if (accept(candidate.left, candidate.top)) return candidate
  }
  // Clamp alternatives into the viewport before giving up; this covers a
  // banner near the right edge where its right-side slot is off-screen.
  for (const candidate of candidates) {
    const clamped = { left: clampLeft(candidate.left), top: clampTop(candidate.top) }
    if (accept(clamped.left, clamped.top)) return clamped
  }
  return null
}

/** One document-level tooltip host for native `title` chrome and any
 * `data-tooltip` control outside the design toolbar. It owns the native title
 * while visible (so both tooltips never stack), defers the portal until the
 * pointer settles, hands off immediately between adjacent controls, and tears
 * the bubble down when its anchor is disabled, removed, pressed, scrolled away
 * or the window loses focus. */
export function SharedTooltipHost() {
  const id = useId()
  const [hint, setHint] = useState<Hint | null>(null)
  const hintRef = useRef<Hint | null>(null)
  hintRef.current = hint
  const [position, setPosition] = useState<{ left: number; top: number; hidden?: boolean }>({ left: 8, top: 8 })
  const tooltip = useRef<HTMLDivElement>(null)
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const candidate = useRef<HTMLElement | null>(null)

  const clearTimer = () => {
    if (timer.current !== null) clearTimeout(timer.current)
    timer.current = null
  }
  const restore = (anchor: HTMLElement) => {
    const stored = anchor.dataset.sharedTooltipTitle
    if (stored !== undefined) {
      if (!anchor.hasAttribute('title')) anchor.setAttribute('title', stored)
      delete anchor.dataset.sharedTooltipTitle
    }
    anchor.removeAttribute('data-shared-tooltip-managed')
  }
  const hide = () => {
    clearTimer()
    candidate.current = null
    const active = hintRef.current
    if (!active) return
    hintRef.current = null
    if (active) restore(active.anchor)
    setHint(null)
  }
  const present = (anchor: HTMLElement, immediate: boolean) => {
    if (!anchor.isConnected || anchor.matches(':disabled,[aria-disabled="true"]')) return
    const text = tooltipText(anchor)
    if (!text) return
    if (immediate) {
      clearTimer()
    } else {
      clearTimer()
      timer.current = setTimeout(() => {
        timer.current = null
        present(anchor, true)
      }, delayMs)
      return
    }
    const previous = hintRef.current
    if (previous && previous.anchor !== anchor) restore(previous.anchor)
    // Warm handoff: an already-visible bubble moves immediately.
    if (previous && previous.anchor !== anchor && !immediate) return
    if (!anchor.dataset.sharedTooltipManaged) {
      const title = anchor.getAttribute('title')
      if (title !== null) {
        anchor.dataset.sharedTooltipTitle = title
        anchor.removeAttribute('title')
      }
      anchor.dataset.sharedTooltipManaged = 'true'
    }
    candidate.current = anchor
    const nextHint = { anchor, text }
    hintRef.current = nextHint
    setHint(nextHint)
  }
  const show = (element: Element | null, immediate: boolean) => {
    const anchor = eligible(element)
    if (!anchor) return
    if (!tooltipText(anchor)) {
      if (hintRef.current?.anchor !== anchor) hide()
      return
    }
    if (candidate.current === anchor && (hintRef.current?.anchor === anchor || timer.current !== null)) return
    candidate.current = anchor
    // Warm handoff while a bubble is already mounted.
    present(anchor, immediate || !!hintRef.current)
  }

  useEffect(() => {
    const over = (event: PointerEvent) => show(event.target as Element | null, false)
    const out = (event: PointerEvent) => {
      const anchor = hintRef.current?.anchor ?? candidate.current
      if (!anchor) return
      const next = event.relatedTarget
      if (next instanceof Node && anchor.contains(next)) return
      // Moving to another eligible control with tooltip copy preserves warm
      // handoff when a tip is already open, and keeps the hover delay when cold.
      const target = eligible(next as Element | null)
      if (target && target !== anchor && tooltipText(target)) {
        const warm = !!hintRef.current
        clearTimer()
        candidate.current = target
        present(target, warm)
        return
      }
      hide()
    }
    const focus = (event: FocusEvent) => {
      const target = event.target as Element | null
      if (target?.matches?.('input:not([type="hidden"]),textarea,[contenteditable]:not([contenteditable="false"])')) {
        if (hintRef.current?.anchor !== target) hide()
      }
      const anchor = eligible(target)
      if (!anchor?.matches(':focus-visible')) return
      present(anchor, true)
    }
    const down = () => hide()
    // Editing any text field makes floating hover tips stale and risks covering
    // the active input (e.g., sibling button tooltip over document title input).
    const typed = (event: Event) => {
      if (!hintRef.current && timer.current === null) return
      if (!(event.target instanceof Node)) return
      hide()
    }
    const key = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !event.defaultPrevented && !event.isComposing && event.keyCode !== 229 &&
          !event.ctrlKey && !event.metaKey && !event.altKey && !event.shiftKey) hide()
    }
    const gone = () => hide()
    const dismiss = () => hide()
    document.addEventListener('pointerover', over, true)
    document.addEventListener('pointerout', out, true)
    document.addEventListener('focusin', focus, true)
    document.addEventListener('pointerdown', down, true)
    document.addEventListener('input', typed, true)
    document.addEventListener('keydown', key, true)
    window.addEventListener('scroll', gone, true)
    document.addEventListener('shared-tooltip-dismiss', dismiss)
    window.addEventListener('blur', gone)
    window.addEventListener('resize', gone)
    return () => {
      clearTimer()
      const active = hintRef.current
      if (active) restore(active.anchor)
      document.removeEventListener('pointerover', over, true)
      document.removeEventListener('pointerout', out, true)
      document.removeEventListener('focusin', focus, true)
      document.removeEventListener('pointerdown', down, true)
      document.removeEventListener('input', typed, true)
      document.removeEventListener('keydown', key, true)
      window.removeEventListener('scroll', gone, true)
      document.removeEventListener('shared-tooltip-dismiss', dismiss)
      window.removeEventListener('blur', gone)
      window.removeEventListener('resize', gone)
    }
  }, [])

  // A control disabled or unmounted mid-hover never receives pointerout.
  useEffect(() => {
    if (!hint) return
    const anchor = hint.anchor
    const dismiss = () => {
      if (!anchor.isConnected || anchor.matches(':disabled,[aria-disabled="true"]')) hide()
    }
    const observer = typeof MutationObserver === 'function' ? new MutationObserver(dismiss) : null
    observer?.observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ['disabled', 'aria-disabled'] })
    return () => observer?.disconnect()
  }, [hint])

  // Re-suppress a title that React restored during a re-render.
  useEffect(() => {
    if (!hint) return
    const anchor = hint.anchor
    if (anchor.hasAttribute('title')) {
      anchor.dataset.sharedTooltipTitle = anchor.getAttribute('title') ?? ''
      anchor.removeAttribute('title')
    }
  }, [hint, hint?.text])

  useLayoutEffect(() => {
    if (!hint) return
    const anchor = hint.anchor
    const described = new Set((anchor.getAttribute('aria-describedby') || '').split(/\s+/).filter(Boolean))
    described.add(id)
    anchor.setAttribute('aria-describedby', [...described].join(' '))
    const place = () => {
      if (!tooltip.current || !anchor.isConnected) return
      const box = anchor.getBoundingClientRect(), bubble = tooltip.current.getBoundingClientRect()
      const viewportW = window.innerWidth || 1024
      const viewportH = window.innerHeight || 768
      const obstacles = [...document.querySelectorAll<HTMLElement>(TOOLTIP_OBSTACLES)]
        .map(element => element.getBoundingClientRect())
      const activeEl = document.activeElement
      if (activeEl instanceof HTMLElement && activeEl !== anchor &&
          activeEl.matches('input:not([type="hidden"]),textarea,[contenteditable]:not([contenteditable="false"])')) {
        obstacles.push(activeEl.getBoundingClientRect())
      }
      const next = sharedTooltipPosition({
        anchor: box, bubbleWidth: bubble.width, bubbleHeight: bubble.height,
        viewportWidth: viewportW, viewportHeight: viewportH, obstacles,
      })
      setPosition(old => {
        if (!next) return old.hidden ? old : { ...old, hidden: true }
        if (!old.hidden && old.left === next.left && old.top === next.top) return old
        return { left: next.left, top: next.top }
      })
    }
    place()
    // One placement per frame even while a panel rebuilds many rows.
    let frame: number | undefined
    const schedule = () => {
      if (frame !== undefined || !window.requestAnimationFrame) return
      frame = window.requestAnimationFrame(() => {
        frame = undefined
        if (hintRef.current?.anchor === anchor) place()
      })
    }
    const observer = typeof MutationObserver === 'function' ? new MutationObserver(schedule) : null
    observer?.observe(document.body, { childList: true, subtree: true })
    return () => {
      observer?.disconnect()
      if (frame !== undefined) window.cancelAnimationFrame(frame)
      const remaining = (anchor.getAttribute('aria-describedby') || '').split(/\s+/).filter(value => value && value !== id)
      if (remaining.length) anchor.setAttribute('aria-describedby', remaining.join(' '))
      else anchor.removeAttribute('aria-describedby')
    }
  }, [hint, id])

  if (!hint || typeof document === 'undefined') return null
  const tooltipStyle = position.hidden
    ? { left: position.left, top: position.top, visibility: 'hidden' as const }
    : { left: position.left, top: position.top }
  return createPortal(
    <TooltipBubble id={id} text={hint.text} className="toolbar-tooltip" bubbleRef={tooltip} style={tooltipStyle} />,
    document.body,
  )
}
