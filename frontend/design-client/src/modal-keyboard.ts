import { useEffect, useLayoutEffect, useRef, type KeyboardEvent as ReactKeyboardEvent, type RefObject } from 'react'

/** Chromium can report keyCode 229 even before isComposing flips. */
export function isCompositionKey(event: Pick<KeyboardEvent, 'isComposing' | 'keyCode'>) {
  return event.isComposing || event.keyCode === 229
}

export function isPlainKey(event: ReactKeyboardEvent) {
  return !event.defaultPrevented && !isCompositionKey(event.nativeEvent) &&
    !event.ctrlKey && !event.metaKey && !event.altKey && !event.shiftKey
}

export function primaryBackdropPress(event: React.PointerEvent, close: () => void) {
  event.stopPropagation()
  if (event.target !== event.currentTarget) return
  event.preventDefault()
  if (event.button === 0 && event.isPrimary !== false) close()
}

// Variant dialogs contain uncommitted text. A drag into or out of the
// dialog must not discard it, even when the release is over the backdrop.
export function useBackdropRelease(close: () => void) {
  const pressed = useRef<number | null>(null)
  return {
    onPointerDownCapture(event: React.PointerEvent) {
      pressed.current = null
      if (event.target === event.currentTarget) primaryBackdropPress(event, () => { pressed.current = event.pointerId })
    },
    onPointerDown(event: React.PointerEvent) { event.stopPropagation() },
    onPointerCancel() { pressed.current = null },
    onPointerUp(event: React.PointerEvent) {
      const matches = pressed.current === event.pointerId
      pressed.current = null
      if (matches) primaryBackdropPress(event, close)
    },
  }
}

// React delegates portal events to BODY. Stop direct backdrop presses in
// capture so native BODY bubble listeners cannot act on the same gesture.
// Inner controls must still receive pointer events before the modal owns them.
export function modalBackdropProps(close: () => void) {
  return {
    onPointerDownCapture(event: React.PointerEvent) {
      if (event.target === event.currentTarget) primaryBackdropPress(event, close)
    },
    onPointerDown(event: React.PointerEvent) { event.stopPropagation() },
  }
}

const NON_TEXT_INPUT_TYPES = new Set([
  'button', 'checkbox', 'color', 'file', 'hidden', 'image', 'radio', 'range', 'reset', 'submit',
])

function inputType(element: Element) {
  const attribute = element.getAttribute?.('type')
  const property = (element as HTMLInputElement).type
  return String(attribute ?? property ?? 'text').toLowerCase() || 'text'
}

export function editableOwnsKeyboard(target: EventTarget | null) {
  // `role="button"` labels inside a number field are pointers only; if a host
  // ever makes one focusable it must still not leak digits/Backspace to the
  // canvas shortcut dispatcher.
  const element = target as Element | null
  if (!element?.closest) return false
  const input = element.closest('input')
  if (input) return !NON_TEXT_INPUT_TYPES.has(inputType(input))
  if (element.closest('textarea,select,[contenteditable]:not([contenteditable="false"]),[role="textbox"],[role="spinbutton"],.number-scrub')) return true
  // Closed combobox triggers are buttons, not text entry surfaces. Only an
  // expanded combobox (or one that is actually an editable input above) owns
  // global keyboard shortcuts while the user is navigating its listbox.
  const combobox = element.closest('[role="combobox"]')
  return combobox?.getAttribute?.('aria-expanded') === 'true'
}

const pointerFocusedControls = new WeakSet<Element>()
const keyboardFocusedControls = new WeakSet<Element>()
const observedModalityDocuments = new WeakSet<Document>()

function matchesFocusVisible(element: Element) {
  try {
    return typeof element.matches === 'function' && element.matches(':focus-visible')
  } catch {
    return false
  }
}

/** Track pointer vs keyboard focus so a Tab-focused native checkbox/range keeps
 * its native Space/Arrow activation while canvas shortcuts resume after a
 * pointer click leaves focus on the control. */
export function observeFocusModality(doc?: Document | null) {
  const target = doc ?? (typeof document === 'undefined' ? null : document)
  if (!target || observedModalityDocuments.has(target)) return
  observedModalityDocuments.add(target)
  let last: 'pointer' | 'keyboard' | null = null
  target.addEventListener('pointerdown', () => { last = 'pointer' }, true)
  target.addEventListener('mousedown', () => { last = 'pointer' }, true)
  target.addEventListener('keydown', event => {
    if (event.key === 'Tab') last = 'keyboard'
  }, true)
  target.addEventListener('focusin', event => {
    const element = event.target as Element | null
    if (!element || typeof element.matches !== 'function') return
    if (last === 'keyboard' || (last === null && matchesFocusVisible(element))) {
      keyboardFocusedControls.add(element)
      pointerFocusedControls.delete(element)
    } else if (last === 'pointer') {
      pointerFocusedControls.add(element)
      keyboardFocusedControls.delete(element)
    } else {
      pointerFocusedControls.delete(element)
      keyboardFocusedControls.delete(element)
    }
  }, true)
}

/** Native checkbox/radio/range activation for keyboard-focused controls. */
export function nativeFormControlOwnsKeyboard(target: EventTarget | null, event: { key?: string } | null | undefined) {
  if (!event) return false
  const input = (target as Element | null)?.closest?.('input') as HTMLInputElement | null
  if (!input) return false
  const type = inputType(input)
  if (type !== 'checkbox' && type !== 'radio' && type !== 'range') return false
  observeFocusModality(input.ownerDocument)
  const keyboard = keyboardFocusedControls.has(input) ||
    (!pointerFocusedControls.has(input) && matchesFocusVisible(input))
  if (!keyboard) return false
  if (type === 'range') return ['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Home', 'End', 'PageUp', 'PageDown'].includes(event.key ?? '')
  if (type === 'radio') return ['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', ' '].includes(event.key ?? '')
  return event.key === ' '
}

/** Return keyboard ownership to the canvas when a non-modal inspector control
 * closes via Escape/selection; fall back to blurring the active control. */
export function releaseFocusToCanvas(from?: Element | null) {
  const doc = from?.ownerDocument ?? (typeof document === 'undefined' ? null : document)
  if (!doc) return false
  const canvas = doc.querySelector<HTMLElement>('[data-testid="canvas"]')
  if (canvas) {
    canvas.focus({ preventScroll: true })
    return true
  }
  const active = doc.activeElement as HTMLElement | null
  if (active && active !== doc.body && typeof active.blur === 'function') active.blur()
  return false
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

// Body-level modals can stack (for example a leave confirmation opened from
// within history or command search). Only the topmost owner may pull focus
// back, so a lower owner can never steal focus from a newer confirmation.
const modalOwnershipStack: symbol[] = []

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
    const token = Symbol('modal-ownership')
    modalOwnershipStack.push(token)
    const isTopmost = () => modalOwnershipStack[modalOwnershipStack.length - 1] === token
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
    const isNode = (value: unknown): value is Node => !!value && (NodeCtor ? value instanceof NodeCtor : typeof (value as Node).nodeType === 'number')
    const ownsNode = (node: EventTarget | null) =>
      isNode(node) && (
        root.contains(node) ||
        // Body-level popovers, menus, and listboxes stay owned by the modal that opened them.
        modalPopoverOwnsNode(node)
      )
    const retain = (event: FocusEvent) => {
      if (!isTopmost() || retaining || !isNode(event.target)) return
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
        if (!isTopmost() || !root.isConnected || (activeEl && activeEl !== document.body && ownsNode(activeEl))) return
        home()
      }, 0)
    }
    document.addEventListener('focusin', retain)
    document.addEventListener('focusout', retainAfterBlur)
    return () => {
      cancelPendingBlur()
      const stackIndex = modalOwnershipStack.lastIndexOf(token)
      if (stackIndex >= 0) modalOwnershipStack.splice(stackIndex, 1)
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
    if (!active || typeof window === 'undefined') return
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
  event: { type: string; target: EventTarget | null; currentTarget: EventTarget | null; button?: number; isPrimary?: boolean; preventDefault(): void; stopPropagation(): void },
  close: () => void,
  pointerDismissed: { current: boolean },
  disabled = false,
) {
  if (disabled || event.target !== event.currentTarget) return
  event.preventDefault()
  event.stopPropagation()
  if (event.type === 'pointerdown' && ((event.button !== undefined && event.button !== 0) || event.isPrimary === false)) return
  if (event.type === 'click' && pointerDismissed.current) {
    pointerDismissed.current = false
    return
  }
  if (event.type === 'pointerdown') pointerDismissed.current = true
  close()
}

const MODAL_OWNED_OVERLAY_SELECTOR = '.property-color-popover, .editable-context-menu, [role="menu"], [role="listbox"]'

/** Body-level color popovers, editable text menus, menus, and listboxes stay
 * owned by the modal that opened them even though their portal node sits
 * outside the dialog DOM subtree. */
export function modalPopoverOwnsNode(node: EventTarget | null): boolean {
  const element = node as {
    closest?: (selector: string) => unknown
    parentElement?: { closest?: (selector: string) => unknown } | null
  } | null
  return !!(element?.closest?.(MODAL_OWNED_OVERLAY_SELECTOR) ?? element?.parentElement?.closest?.(MODAL_OWNED_OVERLAY_SELECTOR))
}

/** True while an open menu/listbox overlay owns Escape, excluding disclosure
 * menus that remain mounted inside closed <details>. */
export function menuOverlayOwnsEscape(): boolean {
  if (typeof document === 'undefined') return false
  return [...document.querySelectorAll('[role="menu"], [role="listbox"]')]
    .some(element => !element.closest('details:not([open]), [hidden], [inert], [aria-hidden="true"]'))
}

function modalElementHidden(element: HTMLElement): boolean {
  if (element.closest('[hidden], [inert], [aria-hidden="true"]')) return true
  for (let current: HTMLElement | null = element; current; current = current.parentElement) {
    if (current.style?.display === 'none') return true
  }
  return false
}

export function modalOwnsKeyboard(target: EventTarget | null) {
  const element = target as HTMLElement | null
  const container = element?.closest?.('[role="dialog"],[role="alertdialog"],[role="menu"],[role="listbox"],[aria-haspopup="listbox"][aria-expanded="true"],details[open] .sketch-layer-filter-options')
  const closedDisclosureMenu = container?.getAttribute?.('role') === 'menu' &&
    !!container.closest?.('details:not([open])')
  const hasVisibleAriaModal = typeof document !== 'undefined' &&
    typeof document.querySelectorAll === 'function' &&
    [...document.querySelectorAll<HTMLElement>('[aria-modal="true"]')].some(el => !modalElementHidden(el))
  return (!!container && !closedDisclosureMenu) || hasVisibleAriaModal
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
  if (event.key === 'Escape' && isPlainKey(event)) {
    event.preventDefault()
    if (!event.repeat) close()
  }
  if (event.key !== 'Tab') return
  wrapModalTabFocus(event, event.currentTarget)
}
