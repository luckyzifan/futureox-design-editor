import { useEffect, useLayoutEffect, useRef, type KeyboardEvent as ReactKeyboardEvent, type RefObject } from 'react'

export function editableOwnsKeyboard(target: EventTarget | null) {
  // `role="button"` labels inside a number field are pointers only; if a host
  // ever makes one focusable it must still not leak digits/Backspace to the
  // canvas shortcut dispatcher.
  return !!(target as Element | null)?.closest?.('input,textarea,select,[contenteditable]:not([contenteditable="false"]),[role="textbox"],[role="combobox"],[role="spinbutton"],.number-scrub')
}

/** Visible, enabled controls. Closed disclosure content, disabled fieldsets, and hidden inputs stay out of the cycle. */
export function modalTabStops(root: ParentNode): HTMLElement[] {
  return [...root.querySelectorAll<HTMLElement>('button, input, textarea, select, a[href], summary, iframe, [tabindex]')].filter(element => {
    if ('disabled' in element && (element as HTMLButtonElement).disabled) return false
    if (element.getAttribute('aria-hidden') === 'true' || element.closest('[hidden],[inert]')) return false
    if (element.tagName === 'SUMMARY' ? element.getAttribute('tabindex') === '-1' : element.tabIndex < 0) return false
    const disabledFieldset = element.closest('fieldset[disabled]')
    if (disabledFieldset) {
      const firstLegend = disabledFieldset.querySelector(':scope > legend')
      if (!firstLegend || !firstLegend.contains(element)) return false
    }
    let ancestor: HTMLElement | null = element.parentElement
    while (ancestor && ancestor !== root) {
      if (ancestor.tagName === 'DETAILS' && !(ancestor as HTMLDetailsElement).open) {
        const isDirectSummary = element.tagName === 'SUMMARY' && element.parentElement === ancestor
        if (!isDirectSummary) return false
      }
      ancestor = ancestor.parentElement
    }
    return true
  })
}

export function isolateModalBackground(container: HTMLElement) {
  const saved: { element: Element; inert: string | null }[] = []
  let node: HTMLElement | null = container
  while (node?.parentElement) {
    for (const sibling of node.parentElement.children) {
      if (sibling === node) continue
      saved.push({ element: sibling, inert: sibling.getAttribute('inert') })
      sibling.setAttribute('inert', '')
    }
    if (node.parentElement === document.body) break
    node = node.parentElement
  }
  return () => {
    for (const { element, inert } of saved) {
      if (inert === null) element.removeAttribute('inert')
      else element.setAttribute('inert', inert)
    }
  }
}

/** Move focus into a dialog, keep Tab inside it, and restore the opener on close.
 * Background siblings are inert so Esc and Tab are not delivered to the page chrome. */
export function useModalOwnership(
  container: RefObject<HTMLElement | null>,
  focus: RefObject<HTMLElement | null>,
  returnFocus?: HTMLElement | null,
  active = true,
) {
  const restore = useRef<HTMLElement | null>(null)
  restore.current = returnFocus ?? null
  useLayoutEffect(() => {
    const root = container.current
    if (!active || !root) return
    const preferred = restore.current
    const opener = preferred?.isConnected ? preferred
      : document.activeElement instanceof HTMLElement && document.activeElement !== document.body ? document.activeElement : null
    const overflow = document.body.style.overflow
    const restoreBackground = isolateModalBackground(root)
    document.body.style.overflow = 'hidden'
    const focusable = () => {
      const control = focus.current
      // Buttons and inputs share this ownership path. A disabled control must not take focus.
      if (control && !('disabled' in control && (control as HTMLButtonElement).disabled)) return control
      return modalTabStops(root)[0] ?? root
    }
    const home = () => {
      if (!root.isConnected) return
      const next = focusable()
      if (!next.isConnected || ('disabled' in next && (next as HTMLButtonElement).disabled)) return
      retaining = true
      next.focus({ preventScroll: true })
      retaining = false
    }
    focusable().focus({ preventScroll: true })
    let retaining = false
    let blurTimer: ReturnType<typeof setTimeout> | null = null
    const cancelPendingBlur = () => {
      if (blurTimer !== null) {
        clearTimeout(blurTimer)
        blurTimer = null
      }
    }
    const view = root.ownerDocument.defaultView
    const NodeCtor = view?.Node ?? (typeof Node !== 'undefined' ? Node : undefined)
    const ElementCtor = view?.Element ?? (typeof Element !== 'undefined' ? Element : undefined)
    const isNode = (value: unknown): value is Node => !!value && (NodeCtor ? value instanceof NodeCtor : typeof (value as Node).nodeType === 'number')
    const isElement = (value: unknown): value is Element => !!value && (ElementCtor ? value instanceof ElementCtor : (value as Node).nodeType === 1)
    const ownsNode = (node: EventTarget | null) =>
      isNode(node) && (
        root.contains(node) ||
        // Inline color dialogs are owned popovers rendered at body level.
        (isElement(node) && !!node.closest('.property-color-popover'))
      )
    const retain = (event: FocusEvent) => {
      if (retaining || !isNode(event.target)) return
      cancelPendingBlur()
      if (ownsNode(event.target)) return
      home()
    }
    // Disabling or removing the focused control moves focus to BODY without a
    // focusin target, so Escape would stop reaching the dialog. In Chromium/Blink
    // focusout fires before document.activeElement updates and microtasks flush
    // while activeElement is transiently BODY, so ignore transitions whose
    // relatedTarget stays inside the modal and defer genuine blur recovery to a
    // macrotask after Blink commits the next activeElement.
    const retainAfterBlur = (event: FocusEvent) => {
      if (retaining || !isNode(event.target) || !root.contains(event.target)) return
      if (ownsNode(event.relatedTarget)) {
        cancelPendingBlur()
        return
      }
      cancelPendingBlur()
      blurTimer = setTimeout(() => {
        blurTimer = null
        const activeEl = document.activeElement
        if (!root.isConnected || (activeEl && activeEl !== document.body && ownsNode(activeEl))) return
        home()
      }, 0)
    }
    document.addEventListener('focusin', retain)
    document.addEventListener('focusout', retainAfterBlur)
    return () => {
      cancelPendingBlur()
      document.removeEventListener('focusin', retain)
      document.removeEventListener('focusout', retainAfterBlur)
      restoreBackground()
      document.body.style.overflow = overflow
      if (opener?.isConnected && opener !== document.body && !opener.closest('[inert]')) opener.focus({ preventScroll: true })
    }
  }, [container, focus, active])
}

/** Bubble-phase Escape fallback for a modal when focus fell back to BODY or
 * another element outside the dialog (for example after its focused control
 * was unmounted). Child popovers still run first and can consume the event. */
export function useModalEscape(active: boolean, close: () => void) {
  const latest = useRef(close)
  latest.current = close
  useEffect(() => {
    if (!active) return
    const escape = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.defaultPrevented || event.isComposing || event.keyCode === 229) return
      event.preventDefault()
      event.stopPropagation()
      if (!event.repeat) latest.current()
    }
    window.addEventListener('keydown', escape)
    return () => window.removeEventListener('keydown', escape)
  }, [active])
}

/** Backdrops close only when pressed directly. Preventing the pointer default
 * keeps the dismissing gesture from leaking focus or a canvas selection, and
 * the click fallback covers synthetic activation without double-closing a
 * pointer sequence that already dismissed the modal. */
export function dismissModalBackdrop(
  event: { type: string; target: EventTarget | null; currentTarget: EventTarget | null; preventDefault(): void; stopPropagation(): void },
  close: () => void,
  pointerDismissed: { current: boolean },
  disabled = false,
) {
  if (disabled || event.target !== event.currentTarget) return
  event.preventDefault()
  event.stopPropagation()
  if (event.type === 'click' && pointerDismissed.current) {
    pointerDismissed.current = false
    return
  }
  if (event.type === 'pointerdown') pointerDismissed.current = true
  close()
}

/** Body-level color popovers stay owned by the modal that opened them even
 * though their portal node sits outside the dialog DOM subtree. */
export function modalPopoverOwnsNode(node: EventTarget | null): boolean {
  const element = node as {
    closest?: (selector: string) => unknown
    parentElement?: { closest?: (selector: string) => unknown } | null
  } | null
  return !!(element?.closest?.('.property-color-popover') ?? element?.parentElement?.closest?.('.property-color-popover'))
}

export function modalOwnsKeyboard(target: EventTarget | null) {
  const element = target as HTMLElement | null
  const container = element?.closest?.('[role="dialog"],[role="alertdialog"],[role="menu"],[role="listbox"],[aria-haspopup="listbox"][aria-expanded="true"],details[open] .sketch-layer-filter-options')
  const closedDisclosureMenu = container?.getAttribute?.('role') === 'menu' &&
    !!container.closest?.('details:not([open])')
  return (!!container && !closedDisclosureMenu) ||
    (typeof document !== 'undefined' && !!document.querySelector('[aria-modal="true"]'))
}

export function wrapModalTabFocus(
  event: Pick<KeyboardEvent, 'shiftKey' | 'preventDefault'>,
  root: HTMLElement | null,
) {
  if (!root) return
  const controls = modalTabStops(root)
  const first = controls[0], last = controls.at(-1)
  const active = document.activeElement
  if (!first) { event.preventDefault(); root.focus(); return }
  if (event.shiftKey && (active === first || !controls.includes(active as HTMLElement))) { event.preventDefault(); last?.focus() }
  else if (!event.shiftKey && (active === last || !controls.includes(active as HTMLElement))) { event.preventDefault(); first.focus() }
}

/** Preserve native button activation; only Escape and focus wrapping are intercepted. */
export function modalKeyDown(event: ReactKeyboardEvent<HTMLElement>, close: () => void) {
  event.stopPropagation()
  if (event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) return
  if (event.key === 'Escape') {
    event.preventDefault()
    if (!event.repeat) close()
  }
  if (event.key !== 'Tab') return
  wrapModalTabFocus(event, event.currentTarget)
}
