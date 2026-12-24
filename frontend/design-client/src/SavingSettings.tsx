import { useEffect, useId, useRef, useState, type ChangeEvent, type FormEvent, type KeyboardEvent as ReactKeyboardEvent } from 'react'
import { useInterfaceText } from './interface-preference'
import {
  AUTOSAVE_INTERVAL_MAX_MS,
  AUTOSAVE_INTERVAL_MIN_MS,
  RECOVERY_LIMIT_MAX,
  RECOVERY_LIMIT_MIN,
  savingPreference,
  useSavingPreferences,
} from './saving-preferences'

type SavingDraft = { interval: string; retention: string }

function parseSavingValue(raw: string, min: number, max: number): number | null {
  const trimmed = raw.trim()
  if (!trimmed) return null
  const value = Number(trimmed)
  return Number.isFinite(value) && value >= min && value <= max ? value : null
}

export function SavingPreferencesSettings({ onRegisterGuard, onEdit }: { onRegisterGuard?: (guard: (() => boolean) | null) => void; onEdit?: () => void } = {}) {
  const text = useInterfaceText()
  const preferences = useSavingPreferences()
  const [draft, setDraft] = useState<SavingDraft>(() => ({
    interval: String(preferences.autosaveIdleMs / 1000),
    retention: String(preferences.recoveryLimit),
  }))
  const [errorFields, setErrorFields] = useState<{ interval: boolean; retention: boolean }>({ interval: false, retention: false })
  const composing = useRef(false)
  const id = useId()
  const inputs = useRef<{ interval: HTMLInputElement | null; retention: HTMLInputElement | null }>({ interval: null, retention: null })
  const draftRef = useRef(draft)
  draftRef.current = draft

  useEffect(() => {
    setDraft({
      interval: String(preferences.autosaveIdleMs / 1000),
      retention: String(preferences.recoveryLimit),
    })
    setErrorFields({ interval: false, retention: false })
  }, [preferences])

  const evaluate = (source = draftRef.current) => {
    const interval = parseSavingValue(source.interval, AUTOSAVE_INTERVAL_MIN_MS / 1000, AUTOSAVE_INTERVAL_MAX_MS / 1000)
    const retention = parseSavingValue(source.retention, RECOVERY_LIMIT_MIN, RECOVERY_LIMIT_MAX)
    const nextErrors = { interval: interval === null, retention: retention === null }
    return { valid: !nextErrors.interval && !nextErrors.retention, interval, retention, nextErrors }
  }

  const commit = (focusOnError = false): boolean => {
    if (composing.current) return false
    const result = evaluate()
    if (result.interval === null || result.retention === null) {
      setErrorFields(result.nextErrors)
      if (focusOnError) (result.nextErrors.interval ? inputs.current.interval : inputs.current.retention)?.focus({ preventScroll: true })
      return false
    }
    setErrorFields({ interval: false, retention: false })
    savingPreference.set({
      autosaveIdleMs: result.interval * 1000,
      recoveryLimit: result.retention,
    })
    return true
  }

  const guardRef = useRef<(() => boolean)>(() => true)
  guardRef.current = () => {
    const current = draftRef.current
    const saved = savingPreference.getSnapshot()
    if (current.interval === String(saved.autosaveIdleMs / 1000) && current.retention === String(saved.recoveryLimit)) return true
    return commit(false)
  }
  useEffect(() => {
    if (!onRegisterGuard) return
    const guard = () => guardRef.current()
    onRegisterGuard(guard)
    return () => onRegisterGuard(null)
  }, [onRegisterGuard])

  const updateDraft = (key: keyof SavingDraft, value: string) => {
    const nextDraft = { ...draftRef.current, [key]: value }
    draftRef.current = nextDraft
    setDraft(nextDraft)
    onEdit?.()
    if (errorFields.interval || errorFields.retention) {
      const check = evaluate(nextDraft)
      setErrorFields(check.valid ? { interval: false, retention: false } : check.nextErrors)
    }
  }
  const keyDown = (key: keyof SavingDraft) => (event: ReactKeyboardEvent<HTMLInputElement>) => {
    if (event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229 || composing.current) return
    if (event.key === 'Enter') {
      event.preventDefault()
      if (!event.repeat) commit(false)
      return
    }
    if (event.key !== 'Escape') return
    const current = draftRef.current
    if (current[key] === String(key === 'interval' ? preferences.autosaveIdleMs / 1000 : preferences.recoveryLimit)) return
    event.preventDefault(); event.stopPropagation()
    const reset = {
      ...current,
      [key]: String(key === 'interval' ? preferences.autosaveIdleMs / 1000 : preferences.recoveryLimit),
    }
    event.currentTarget.value = reset[key]
    draftRef.current = reset
    setDraft(reset)
    setErrorFields({ interval: false, retention: false })
  }

  const inputHandlers = (key: keyof SavingDraft) => ({
    onChange: (event: ChangeEvent<HTMLInputElement>) => updateDraft(key, event.currentTarget.value),
    onInput: (event: FormEvent<HTMLInputElement>) => updateDraft(key, event.currentTarget.value),
    onCompositionStart: () => { composing.current = true },
    onCompositionEnd: () => { composing.current = false },
    onBlur: () => { commit(false) },
    onKeyDown: keyDown(key),
  })

  return <div className="settings-card saving-preferences-settings">
    <h3>{text.savingCardTitle}</h3>
    <div className="settings-select-row">
      <label htmlFor={`${id}-autosave-interval`}>{text.savingIntervalLabel}</label>
      <input
        ref={node => { inputs.current.interval = node }}
        id={`${id}-autosave-interval`}
        data-testid="autosave-interval-seconds"
        type="number"
        min={AUTOSAVE_INTERVAL_MIN_MS / 1000}
        max={AUTOSAVE_INTERVAL_MAX_MS / 1000}
        step={1}
        value={draft.interval}
        aria-invalid={errorFields.interval}
        aria-describedby={`${id}-autosave-help${errorFields.interval ? ` ${id}-autosave-error` : ''}`}
        {...inputHandlers('interval')}
      />
    </div>
    <p className="settings-help" id={`${id}-autosave-help`}>{text.savingIntervalHelp}</p>
    {errorFields.interval && <p id={`${id}-autosave-error`} role="alert" className="settings-help">{text.savingIntervalError}</p>}
    <div className="settings-select-row">
      <label htmlFor={`${id}-recovery-retention`}>{text.savingRetentionLabel}</label>
      <input
        ref={node => { inputs.current.retention = node }}
        id={`${id}-recovery-retention`}
        data-testid="recovery-retention-limit"
        type="number"
        min={RECOVERY_LIMIT_MIN}
        max={RECOVERY_LIMIT_MAX}
        step={1}
        value={draft.retention}
        aria-invalid={errorFields.retention}
        aria-describedby={`${id}-retention-help${errorFields.retention ? ` ${id}-retention-error` : ''}`}
        {...inputHandlers('retention')}
      />
    </div>
    <p className="settings-help" id={`${id}-retention-help`}>{text.savingRetentionHelp}</p>
    {errorFields.retention && <p id={`${id}-retention-error`} role="alert" className="settings-help">{text.savingRetentionError}</p>}
  </div>
}
