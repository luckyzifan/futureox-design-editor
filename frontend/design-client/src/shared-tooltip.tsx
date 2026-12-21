import { useEffect, useId, useLayoutEffect, useRef, useState, type CSSProperties, type Ref } from 'react'
import { createPortal } from 'react-dom'

/** Split a trailing shortcut annotation from tooltip copy. Native `title`
 * strings like `Code block (B)` or `撤销 (⌘Z)` keep their label and surface the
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

const delayMs = 420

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
  const [position, setPosition] = useState({ left: 8, top: 8 })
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
      // Moving to another eligible control schedules that control instead of
      // flashing the bubble off between adjacent tools.
      const target = eligible(next as Element | null)
      if (target && target !== anchor) {
        clearTimer()
        present(target, true)
        return
      }
      hide()
    }
    const focus = (event: FocusEvent) => {
      const anchor = eligible(event.target as Element | null)
      if (!anchor?.matches(':focus-visible')) return
      present(anchor, true)
    }
    const down = () => hide()
    // Editing the anchored field makes a value bubble like "0" stale the moment
    // the first keystroke lands; dismiss it with the edit instead of leaving it
    // floating over the field while the user types.
    const typed = (event: Event) => {
      const anchor = hintRef.current?.anchor
      if (!anchor || !(event.target instanceof Node) || !anchor.contains(event.target)) return
      hide()
    }
    const key = (event: KeyboardEvent) => { if (event.key === 'Escape') hide() }
    const gone = () => { if (!hintRef.current) return; hide() }
    document.addEventListener('pointerover', over, true)
    document.addEventListener('pointerout', out, true)
    document.addEventListener('focusin', focus, true)
    document.addEventListener('pointerdown', down, true)
    document.addEventListener('input', typed, true)
    document.addEventListener('keydown', key, true)
    document.addEventListener('scroll', gone, true)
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
      document.removeEventListener('scroll', gone, true)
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
      const left = Math.max(8, Math.min(box.left + (box.width - bubble.width) / 2, Math.max(8, viewportW - bubble.width - 8)))
      const preferredTop = box.top - bubble.height - 8
      const rawTop = preferredTop >= 8 ? preferredTop : box.bottom + 8
      const top = Math.max(8, Math.min(rawTop, Math.max(8, viewportH - bubble.height - 8)))
      setPosition(old => old.left === left && old.top === top ? old : { left, top })
    }
    place()
    window.addEventListener('resize', place)
    window.addEventListener('scroll', place, true)
    return () => {
      window.removeEventListener('resize', place)
      window.removeEventListener('scroll', place, true)
      const remaining = (anchor.getAttribute('aria-describedby') || '').split(/\s+/).filter(value => value && value !== id)
      if (remaining.length) anchor.setAttribute('aria-describedby', remaining.join(' '))
      else anchor.removeAttribute('aria-describedby')
    }
  }, [hint, id])

  if (!hint || typeof document === 'undefined') return null
  return createPortal(
    <TooltipBubble id={id} text={hint.text} className="toolbar-tooltip" bubbleRef={tooltip} style={position} />,
    document.body,
  )
}
