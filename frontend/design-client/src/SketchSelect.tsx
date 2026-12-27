import {
  Children,
  Fragment,
  isValidElement,
  useEffect,
  useRef,
  type CSSProperties,
  type FocusEvent as ReactFocusEvent,
  type KeyboardEvent as ReactKeyboardEvent,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
  type Ref,
} from 'react'
import { AppSelect, type AppSelectOption } from './AppSelect'
import { FontFaceOptions, fontFaceOptionEntries } from './FontFaceOptions'
import { usePropertyText } from './property-interface-messages'

function nodeText(node: ReactNode): string {
  if (typeof node === 'string' || typeof node === 'number') return String(node)
  if (Array.isArray(node)) return node.map(nodeText).join('')
  if (isValidElement(node)) return nodeText((node.props as { children?: ReactNode }).children)
  return ''
}

function collectOptions(children: ReactNode, group: string | undefined, out: AppSelectOption[], tr: (source: string) => string) {
  Children.forEach(children, child => {
    if (!isValidElement(child)) return
    const props = child.props as {
      value?: string | number
      children?: ReactNode
      disabled?: boolean
      label?: string
    }
    if (child.type === Fragment) {
      collectOptions(props.children, group, out, tr)
      return
    }
    if (child.type === FontFaceOptions) {
      const fonts = (child.props as { fonts?: import('./model').DesignDocument['fonts'] }).fonts
      for (const entry of fontFaceOptionEntries(fonts, tr)) out.push({ ...entry, triggerLabel: entry.label })
      return
    }
    if (child.type === 'optgroup') {
      collectOptions(props.children, props.label, out, tr)
      return
    }
    if (child.type === 'option') {
      const text = nodeText(props.children)
      const value = props.value === undefined ? text : String(props.value)
      out.push({
        value,
        label: text,
        triggerLabel: text,
        disabled: props.disabled,
        group,
      })
    }
  })
}

/**
 * In-app replacement for native `<select>` controls in Sketch surfaces.
 * Accepts the same `<option>`/`<optgroup>` JSX children, extracts their labels
 * and renders the shared keyboard-accessible AppSelect listbox instead.
 */
export function SketchSelect({
  value,
  onChange,
  children,
  'aria-label': ariaLabel,
  title,
  disabled = false,
  className,
  style,
  autoFocus = false,
  name,
  id,
  ref,
  size: _size,
  onPointerDown,
  onBlur,
  onFocus,
  onKeyDown,
  'data-testid': dataTestId,
  ...rest
}: {
  value?: string | number | readonly string[]
  onChange?: (event: {
    target: { value: string; name?: string }
    currentTarget: { value: string; name?: string }
  }) => void
  children?: ReactNode
  'aria-label'?: string
  title?: string
  disabled?: boolean
  className?: string
  style?: CSSProperties
  autoFocus?: boolean
  name?: string
  id?: string
  ref?: any
  size?: number
  onPointerDown?: (event: ReactPointerEvent<HTMLButtonElement>) => void
  onBlur?: (event: ReactFocusEvent<HTMLButtonElement>) => void
  onFocus?: (event: ReactFocusEvent<HTMLButtonElement>) => void
  onKeyDown?: (event: ReactKeyboardEvent<HTMLButtonElement>) => void
  'data-testid'?: string
  [key: string]: unknown
}) {
  const { tr } = usePropertyText()
  const trigger = useRef<HTMLButtonElement>(null)
  const setTrigger = (node: HTMLButtonElement | null) => {
    trigger.current = node
    if (typeof ref === 'function') ref(node)
    else if (ref && typeof ref === 'object') (ref as { current: HTMLButtonElement | null }).current = node
  }
  const stringValue = Array.isArray(value) ? String(value[0] ?? '') : String(value ?? '')
  const options: AppSelectOption[] = []
  collectOptions(children, undefined, options, tr)
  useEffect(() => {
    if (autoFocus) trigger.current?.focus({ preventScroll: true })
  }, [autoFocus])
  const handleChange = (next: string) => {
    const event = {
      target: { value: next, name },
      currentTarget: { value: next, name },
    }
    onChange?.(event)
  }
  return <AppSelect
    id={id}
    name={name}
    className={className}
    ariaLabel={ariaLabel ?? title ?? name ?? ''}
    value={stringValue}
    options={options}
    disabled={disabled}
    triggerTestId={dataTestId}
    triggerProps={{
      ...rest,
      title,
      style,
      onPointerDown,
      onBlur,
      onFocus,
      onKeyDown,
    }}
    triggerRef={setTrigger}
    onChange={handleChange}
  />
}
