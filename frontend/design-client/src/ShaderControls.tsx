import { useEffect, useMemo, useState } from 'react'
import { ColorInput } from './ColorInput'
import { DraftInput } from './DraftInput'
import { displayColorHex } from './color'
import { shaderError, shaderUniforms, SHADER_MAX_SOURCE_CHARS, type ShaderDefinition, type ShaderUniform } from './shader-model'
import { shaderPreviewDataUrl } from './shader-eval'
import { usePropertyText } from './property-interface-messages'

const SHADER_HEX_COLOR = /^#(?:[0-9a-fA-F]{3,4}|[0-9a-fA-F]{6}|[0-9a-fA-F]{8})$/

function cloneShader(shader: ShaderDefinition): ShaderDefinition {
  return {
    ...shader,
    ...(shader.uniforms ? { uniforms: shader.uniforms.map(u => ({ ...u, value: Array.isArray(u.value) ? [...u.value] : u.value })) } : {}),
  }
}

export function patchShaderUniform(shader: ShaderDefinition, index: number, value: ShaderUniform['value']): ShaderDefinition | undefined {
  const next = cloneShader(shader)
  if (!next.uniforms?.[index]) return undefined
  next.uniforms[index] = { ...next.uniforms[index], value: Array.isArray(value) ? [...value] : value }
  return shaderError(next) ? undefined : next
}

export function patchShaderSource(shader: ShaderDefinition, source: string): ShaderDefinition | undefined {
  if (typeof source !== 'string' || source.length > SHADER_MAX_SOURCE_CHARS) return undefined
  const next = { ...cloneShader(shader), source }
  return shaderError(next) ? undefined : next
}

function withUniformValue(shader: ShaderDefinition, index: number, value: ShaderUniform['value']): ShaderDefinition {
  const next = cloneShader(shader)
  if (next.uniforms?.[index]) {
    next.uniforms[index] = { ...next.uniforms[index], value: Array.isArray(value) ? [...value] : value }
  }
  return next
}

function uniformInputValue(uniform: ShaderUniform): string {
  return typeof uniform.value === 'number' ? String(uniform.value) : ''
}

/** Uniform parameter panel and bounded local preview for a custom WGSL shader.
 * Edits validate through the same shader admission path as document storage;
 * rejected values never mutate the document. */
export function ShaderControls({
  shader, onChange, width = 240, height = 140, disabled = false, compact = false,
}: {
  shader: ShaderDefinition
  onChange?: (shader: ShaderDefinition) => void
  width?: number
  height?: number
  disabled?: boolean
  compact?: boolean
}) {
  const { tr } = usePropertyText()
  const [sourceDraft, setSourceDraft] = useState(shader.source)
  const [error, setError] = useState('')
  useEffect(() => { setSourceDraft(shader.source); setError('') }, [shader.id, shader.source])
  const preview = useMemo(
    () => shaderPreviewDataUrl(shader, Math.max(16, Math.min(width, 256)), Math.max(16, Math.min(height, 256))),
    [shader, width, height],
  )
  const updateUniform = (index: number, value: ShaderUniform['value']) => {
    const next = cloneShader(shader)
    if (!next.uniforms?.[index]) return
    next.uniforms[index] = { ...next.uniforms[index], value: Array.isArray(value) ? [...value] : value }
    const problem = shaderError(next)
    if (problem) { setError(problem); return }
    setError('')
    onChange?.(next)
  }
  const commitSource = () => {
    if (sourceDraft === shader.source) return
    const next = patchShaderSource(shader, sourceDraft)
    if (!next) { setError(shaderError({ ...shader, source: sourceDraft }) ?? tr('着色器源码不被允许')); return }
    setError('')
    onChange?.(next)
  }
  const uniforms = shaderUniforms(shader)
  return (
    <div className="shader-controls" data-testid="shader-controls" data-shader-id={shader.id}>
      {!compact && (
        <div className="shader-preview" data-testid="shader-preview">
          {preview
            ? <img src={preview} alt={tr('着色器预览')} width={Math.min(width, 256)} height={Math.min(height, 256)} style={{ maxWidth: '100%', height: 'auto', imageRendering: 'auto' }} />
            : <p role="status">{tr('着色器预览不可用')}</p>}
        </div>
      )}
      <label className="labeled-select">
        <span>{tr('着色器名称')}</span>
        <DraftInput
          key={`${shader.id}:name`}
          type="text"
          aria-label={tr('着色器名称')}
          value={shader.name}
          maxLength={200}
          disabled={disabled || !onChange}
          revertOnInvalid
          normalize={value => value.trim()}
          validate={value => !shaderError({ ...cloneShader(shader), name: value })}
          onCommit={name => {
            const next = { ...cloneShader(shader), name }
            const problem = shaderError(next)
            if (problem) { setError(problem); return }
            setError('')
            onChange?.(next)
          }}
        />
      </label>
      {uniforms.length > 0 && (
        <fieldset className="shader-uniforms" disabled={disabled || !onChange}>
          <legend>{tr('着色器参数')}</legend>
          {uniforms.map((uniform, index) => {
            const label = uniform.label || uniform.key
            if (uniform.type === 'bool') {
              return (
                <label key={uniform.key} className="check-row">
                  <input
                    type="checkbox"
                    aria-label={label}
                    checked={uniform.value === true}
                    onChange={event => updateUniform(index, event.target.checked)}
                  />
                  {label}
                </label>
              )
            }
            if (uniform.type === 'color') {
              const value = typeof uniform.value === 'string' && SHADER_HEX_COLOR.test(uniform.value) ? uniform.value : '#ffffff'
              return (
                <div key={uniform.key} className="shader-uniform-field">
                  <span>{label}</span>
                  <ColorInput
                    label={label}
                    value={value}
                    editableHex
                    onChange={next => {
                      const hex = SHADER_HEX_COLOR.test(next) ? next : (displayColorHex(next) ?? next)
                      updateUniform(index, hex)
                    }}
                  />
                </div>
              )
            }
            if (uniform.type === 'vec2' || uniform.type === 'vec3' || uniform.type === 'vec4') {
              const values = Array.isArray(uniform.value) ? uniform.value : []
              return (
                <div key={uniform.key} className="shader-uniform-vector" role="group" aria-label={label}>
                  <span>{label}</span>
                  {values.map((component, componentIndex) => (
                    <DraftInput
                      key={`${shader.id}:${uniform.key}-${componentIndex}`}
                      type="text"
                      inputMode="decimal"
                      aria-label={`${label}.${'xyzw'[componentIndex]}`}
                      value={String(component)}
                      disabled={disabled || !onChange}
                      revertOnInvalid
                      normalize={raw => raw.trim()}
                      validate={raw => {
                        if (!raw) return false
                        const parsed = Number(raw)
                        if (!Number.isFinite(parsed)) return false
                        const next = [...values]
                        next[componentIndex] = parsed
                        return !shaderError(withUniformValue(shader, index, next))
                      }}
                      onCommit={raw => {
                        const parsed = Number(raw)
                        if (!Number.isFinite(parsed)) return
                        const next = [...values]
                        next[componentIndex] = parsed
                        updateUniform(index, next)
                      }}
                    />
                  ))}
                </div>
              )
            }
            const parseScalar = (raw: string): number | null => {
              if (!raw) return null
              const parsed = Number(raw)
              if (!Number.isFinite(parsed)) return null
              return uniform.type === 'int' ? Math.round(parsed) : parsed
            }
            return (
              <label key={uniform.key} className="shader-uniform-field">
                <span>{label}</span>
                <DraftInput
                  key={`${shader.id}:${uniform.key}`}
                  type="text"
                  inputMode={uniform.type === 'int' ? 'numeric' : 'decimal'}
                  aria-label={label}
                  value={uniformInputValue(uniform)}
                  disabled={disabled || !onChange}
                  revertOnInvalid
                  normalize={raw => raw.trim()}
                  validate={raw => {
                    const parsed = parseScalar(raw)
                    return parsed !== null && !shaderError(withUniformValue(shader, index, parsed))
                  }}
                  onCommit={raw => {
                    const parsed = parseScalar(raw)
                    if (parsed === null) return
                    updateUniform(index, parsed)
                  }}
                />
              </label>
            )
          })}
        </fieldset>
      )}
      {!compact && (
        <details className="shader-source">
          <summary>{tr('着色器源码')}</summary>
          <textarea
            aria-label={tr('着色器源码 (WGSL)')}
            value={sourceDraft}
            rows={8}
            maxLength={SHADER_MAX_SOURCE_CHARS}
            spellCheck={false}
            disabled={disabled || !onChange}
            onChange={event => setSourceDraft(event.target.value)}
            onBlur={commitSource}
          />
          <button type="button" disabled={disabled || !onChange || sourceDraft === shader.source} onClick={commitSource}>{tr('应用着色器源码')}</button>
        </details>
      )}
      {error && <p role="alert" data-testid="shader-error">{error}</p>}
    </div>
  )
}
