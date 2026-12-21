import { useInterfaceText } from './interface-preference'
import { useEffect, useId, useRef, useState, useSyncExternalStore } from 'react'
import { nudgePreference, validNudgeSettings } from './nudge-preference'

function validNudgeStep(raw: string): { valid: boolean; value: number } {
  if (!raw.trim()) return { valid: false, value: NaN }
  const value = Number(raw)
  return { valid: Number.isFinite(value) && value >= 0.01 && value <= 1e6, value }
}

export function NudgeSettings({ onRegisterGuard }: { onRegisterGuard?: (guard: (() => boolean) | null) => void } = {}) {
  const text = useInterfaceText()
  const preference = useSyncExternalStore(nudgePreference.subscribe, nudgePreference.getSnapshot)
  const [draft, setDraft] = useState({ small: String(preference.small), big: String(preference.big) })
  const [errorFields, setErrorFields] = useState<{ small: boolean; big: boolean }>({ small: false, big: false })
  const composing = useRef(false), id = useId()
  const inputs = useRef<{ small: HTMLInputElement | null; big: HTMLInputElement | null }>({ small: null, big: null })
  const draftRef = useRef(draft)
  draftRef.current = draft
  useEffect(() => {
    setDraft({ small: String(preference.small), big: String(preference.big) })
    setErrorFields({ small: false, big: false })
  }, [preference])
  const evaluate = (source = draftRef.current) => {
    const small = validNudgeStep(source.small)
    const big = validNudgeStep(source.big)
    const orderInvalid = small.valid && big.valid && big.value < small.value
    const nextErrors = {
      small: !small.valid || orderInvalid,
      big: !big.valid || orderInvalid,
    }
    const valid = !nextErrors.small && !nextErrors.big && validNudgeSettings({ small: small.value, big: big.value })
    return { valid, small: small.value, big: big.value, nextErrors }
  }
  const commit = (focusOnError = false): boolean => {
    if (composing.current) return false
    const result = evaluate()
    if (!result.valid) {
      setErrorFields(result.nextErrors)
      if (focusOnError) {
        const target = result.nextErrors.small ? inputs.current.small : inputs.current.big
        target?.focus({ preventScroll: true })
      }
      return false
    }
    setErrorFields({ small: false, big: false })
    nudgePreference.set({ small: result.small, big: result.big })
    return true
  }
  const guardRef = useRef<() => boolean>(() => true)
  guardRef.current = () => {
    const current = draftRef.current
    if (current.small === String(preference.small) && current.big === String(preference.big)) return true
    return commit(false)
  }
  useEffect(() => {
    if (!onRegisterGuard) return
    const guard = () => guardRef.current()
    onRegisterGuard(guard)
    return () => onRegisterGuard(null)
  }, [onRegisterGuard])
  const hasError = errorFields.small || errorFields.big
  return <div className="nudge-settings">
    <h3>{text.nudge}</h3>
    <p className="settings-help" id={`${id}-help`}>{text.nudgeHelp}</p>
    {(['small', 'big'] as const).map(key => <label key={key}>{key === 'small' ? text.smallStep : text.bigStep}
      <input ref={node => { inputs.current[key] = node }} type="number" min="0.01" max="1000000" step="any" value={draft[key]}
        aria-invalid={errorFields[key]} aria-describedby={`${id}-help${hasError ? ` ${id}-error` : ''}`}
        onInput={event => {
          const nextValue = event.currentTarget.value
          const nextDraft = { ...draftRef.current, [key]: nextValue }
          draftRef.current = nextDraft
          setDraft(nextDraft)
          if (errorFields.small || errorFields.big) {
            const check = evaluate(nextDraft)
            if (check.valid) setErrorFields({ small: false, big: false })
            else setErrorFields(check.nextErrors)
          }
        }}
        onCompositionStart={() => { composing.current = true }} onCompositionEnd={() => { composing.current = false }}
        onBlur={() => { commit(false) }} onKeyDown={event => {
          if (event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229 || composing.current) return
          if (event.key === 'Enter') { event.preventDefault(); if (!event.repeat) commit(false) }
          if (event.key === 'Escape') {
            const current = draftRef.current
            if (current.small === String(preference.small) && current.big === String(preference.big)) return
            event.preventDefault(); event.stopPropagation()
            const reset = { small: String(preference.small), big: String(preference.big) }
            draftRef.current = reset
            setDraft(reset)
            setErrorFields({ small: false, big: false })
          }
        }} />
    </label>)}
    {hasError && <p id={`${id}-error`} role="alert">{text.nudgeError}</p>}
  </div>
}
