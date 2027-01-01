import { DraftInput } from './DraftInput'
import type { Editor } from './engine'
import type { PrototypeAction } from './prototype'
import { authoredSpring, defaultSpringForEasing, springDurationPreview } from './prototype-spring-physics'

const fields = [
  { key: 'mass', min: 0.01, max: 100, step: 0.1, en: 'Mass', zh: '质量' },
  { key: 'stiffness', min: 1, max: 10000, step: 10, en: 'Stiffness', zh: '刚度' },
  { key: 'damping', min: 0.1, max: 1000, step: 1, en: 'Damping', zh: '阻尼' },
  { key: 'initialVelocity', min: -1e6, max: 1e6, step: 0.5, en: 'Initial velocity', zh: '初速度' },
] as const

function parameters(action: PrototypeAction) {
  const defaults = defaultSpringForEasing(action.easingCurve)
  return defaults && (authoredSpring(action) ?? defaults)
}

export function PrototypeSpringEditor({ editor, actions, english, disabled, sketch, update }: {
  editor: Editor
  actions: PrototypeAction[]
  english: boolean
  disabled: boolean
  sketch?: boolean
  update: (apply: (action: PrototypeAction) => void) => void
}) {
  const params = actions.map(parameters)
  if (!params.length || params.some(value => !value)) return null
  const group = sketch ? 'sketch-spring-editor' : 'prototype-spring-editor'
  const duration = actions.length === 1 ? springDurationPreview(actions[0]) : undefined
  return <div className={group} data-testid={group}
    style={{ display: 'grid', gap: 4, gridTemplateColumns: 'repeat(2, minmax(0, 1fr))' }}>
    {fields.map(({ key, min, max, step, en, zh }) => {
      const label = sketch || key === 'initialVelocity' ? (english ? en : zh) : key
      const value = params[0]?.[key] ?? 0
      const mixed = params.some(sp => (sp?.[key] ?? 0) !== value)
      return <label key={key} style={{ display: 'grid', gridTemplateColumns: 'minmax(0, 1fr)', gap: 2 }}>
        <span>{label}</span>
        <DraftInput editor={editor} forwardHistoryKeys revertOnInvalid type="number" inputMode="decimal"
          aria-label={label} data-testid={`prototype-spring-${key}`} disabled={disabled} min={min} max={max} step={step}
          placeholder={mixed ? (english ? 'Mixed' : '混合') : undefined} value={mixed ? '' : String(value)}
          validate={raw => raw.trim() !== '' && Number.isFinite(Number(raw)) && Number(raw) >= min && Number(raw) <= max}
          onCommit={raw => update(action => {
            const current = parameters(action)
            if (!current) return
            action.springParams = { ...current, [key]: Number(raw) }
            action.springPreset = 'custom'
          })} />
      </label>
    })}
    {duration !== undefined && <button type="button" data-testid="prototype-spring-auto" style={{ gridColumn: '1 / -1' }}
      disabled={disabled || actions[0].durationMs === undefined}
      onClick={() => update(action => {
        if (springDurationPreview(action) !== undefined) delete action.durationMs
      })}>
      {english ? 'Auto duration' : '自动时长'} · {duration} ms
    </button>}
  </div>
}
