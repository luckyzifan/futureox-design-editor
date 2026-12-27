import { useEffect, useRef, useState } from 'react'
import { AppSelect } from '../AppSelect'
import { isCompositionKey, isPlainKey, menuOverlayOwnsEscape } from '../modal-keyboard'
import type { PluginPromptFormField, PluginPromptRequest } from './rich-host/session'

export type PluginPromptFormValues = Record<string, string | number | boolean>

export function initialPromptFormValues(fields: readonly PluginPromptFormField[] | undefined): PluginPromptFormValues {
  const initial: PluginPromptFormValues = {}
  for (const field of fields ?? []) {
    if (field.kind === 'select' || field.kind === 'radio') initial[field.id] = field.selectedIndex
    else if (field.kind === 'text') initial[field.id] = field.value
    else initial[field.id] = field.checked
  }
  return initial
}

export function PluginPromptDialog({
  request,
  value,
  formValues,
  headingFallback,
  confirmFallback,
  cancelFallback,
  onValueChange,
  onFormValueChange,
  onConfirm,
  onCancel,
}: {
  request: PluginPromptRequest
  value: string
  formValues: PluginPromptFormValues
  headingFallback: string
  confirmFallback: string
  cancelFallback: string
  onValueChange: (next: string) => void
  onFormValueChange: (id: string, next: string | number | boolean) => void
  onConfirm: () => void
  onCancel: () => void
}) {
  const heading = request.title || headingFallback
  const confirmLabel = request.confirmLabel || confirmFallback
  const cancelLabel = request.cancelLabel || cancelFallback
  const isForm = request.type === 'form' && Array.isArray(request.fields) && request.fields.length > 0
  const [settled, setSettled] = useState(false)
  const settledRef = useRef(false)
  const composingRef = useRef(false)
  useEffect(() => {
    settledRef.current = false
    composingRef.current = false
    setSettled(false)
  }, [request])
  const confirmOnce = () => {
    if (settledRef.current || composingRef.current) return
    settledRef.current = true
    setSettled(true)
    onConfirm()
  }
  const cancelOnce = () => {
    if (settledRef.current) return
    settledRef.current = true
    setSettled(true)
    onCancel()
  }

  return (
    <form
      role="dialog"
      aria-label={heading}
      className="dialog-card plugin-input-prompt"
      data-testid="plugin-input-prompt"
      onKeyDown={event => {
        if (event.defaultPrevented || composingRef.current || isCompositionKey(event.nativeEvent)) {
          if (event.key === 'Enter') event.preventDefault()
          return
        }
        if (event.key === 'Escape' && isPlainKey(event)) {
          if (menuOverlayOwnsEscape()) return
          event.preventDefault()
          event.stopPropagation()
          cancelOnce()
        }
      }}
      onSubmit={event => {
        event.preventDefault()
        confirmOnce()
      }}
    >
      <h3>{heading}</h3>
      {request.message ? <p>{request.message}</p> : null}
      {isForm ? (
        <div className="plugin-prompt-fields">
          {request.fields?.map(field => {
            if (field.kind === 'select') {
              const currentIndex = typeof formValues[field.id] === 'number' ? Number(formValues[field.id]) : field.selectedIndex
              const safeIndex = Math.max(0, Math.min(field.options.length - 1, currentIndex))
              return (
                <div key={field.id} className="plugin-prompt-field">
                  <span className="plugin-prompt-label">{field.label}</span>
                  <AppSelect
                    triggerTestId={`plugin-prompt-field-${field.id}`}
                    ariaLabel={field.label}
                    value={String(safeIndex)}
                    options={field.options.map((opt, idx) => ({ value: String(idx), label: opt }))}
                    onChange={selected => {
                      const parsed = Number(selected)
                      onFormValueChange(field.id, Number.isFinite(parsed) ? parsed : 0)
                    }}
                  />
                  {field.description ? <small className="plugin-prompt-desc">{field.description}</small> : null}
                </div>
              )
            }
            if (field.kind === 'radio') {
              const currentIndex = typeof formValues[field.id] === 'number' ? Number(formValues[field.id]) : field.selectedIndex
              return (
                <fieldset key={field.id} className="plugin-prompt-fieldset" data-testid={`plugin-prompt-field-${field.id}`}>
                  <legend className="plugin-prompt-label">{field.label}</legend>
                  <div className="plugin-prompt-radio-group">
                    {field.options.map((opt, idx) => (
                      <label key={`${field.id}-${idx}`} className="plugin-prompt-choice">
                        <input
                          type="radio"
                          name={`plugin-prompt-${field.id}`}
                          data-testid={`plugin-prompt-field-${field.id}-${idx}`}
                          checked={currentIndex === idx}
                          onChange={() => onFormValueChange(field.id, idx)}
                        />
                        <span>{opt}</span>
                      </label>
                    ))}
                  </div>
                </fieldset>
              )
            }
            if (field.kind === 'checkbox') {
              const checked = typeof formValues[field.id] === 'boolean' ? Boolean(formValues[field.id]) : field.checked
              return (
                <label key={field.id} className="plugin-prompt-choice plugin-prompt-checkbox">
                  <input
                    type="checkbox"
                    data-testid={`plugin-prompt-field-${field.id}`}
                    checked={checked}
                    onChange={event => onFormValueChange(field.id, event.currentTarget.checked)}
                  />
                  <span>{field.label}</span>
                </label>
              )
            }
            const textValue = typeof formValues[field.id] === 'string' ? String(formValues[field.id]) : field.value
            return (
              <label key={field.id} className="plugin-prompt-field">
                <span className="plugin-prompt-label">{field.label}</span>
                <input
                  type="text"
                  data-testid={`plugin-prompt-field-${field.id}`}
                  aria-label={field.label}
                  value={textValue}
                  onCompositionStart={() => { composingRef.current = true }}
                  onCompositionEnd={() => { composingRef.current = false }}
                  onChange={event => onFormValueChange(field.id, event.currentTarget.value)}
                />
              </label>
            )
          })}
        </div>
      ) : request.type === 'selection' && request.possibleValues?.length ? (
        <AppSelect
          triggerTestId="plugin-prompt-input"
          ariaLabel={request.message}
          value={value}
          options={request.possibleValues.map(opt => ({ value: opt, label: opt }))}
          onChange={onValueChange}
        />
      ) : (
        <input
          type="text"
          data-testid="plugin-prompt-input"
          aria-label={request.message}
          value={value}
          onCompositionStart={() => { composingRef.current = true }}
          onCompositionEnd={() => { composingRef.current = false }}
          onChange={event => onValueChange(event.currentTarget.value)}
        />
      )}
      <div className="plugin-prompt-actions">
        <button type="submit" className="plugin-panel-primary" data-testid="plugin-prompt-confirm" disabled={settled}>{confirmLabel}</button>
        <button type="button" data-testid="plugin-prompt-cancel" disabled={settled} onClick={cancelOnce}>{cancelLabel}</button>
      </div>
    </form>
  )
}
