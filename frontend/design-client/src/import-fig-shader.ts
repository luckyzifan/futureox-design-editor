/** Extract a locally executable WGSL shader from a `.fig` shader paint/effect.
 * Invalid, oversized or unsupported shader payloads return undefined so the
 * importer keeps the explicit unsupported_feature diagnostic instead of
 * flattening the paint or fabricating source. */
import { effect, paint, type Effect, type Paint } from './model'
import type { Blend } from './model'
import {
  defaultUniformValue,
  deriveShaderId,
  makeShaderDefinition,
  shaderError,
  type ShaderDefinition,
  type ShaderUniform,
  type ShaderUniformType,
} from './shader-model'

function sourceOf(record: any): string | undefined {
  const values: unknown[] = [
    record?.shaderCode,
    record?.shaderFill,
    record?.shaderProgram,
    record?.shader,
    record?.shader?.source,
    record?.shader?.code,
    record?.shader?.wgsl,
    record?.shader?.script,
    record?.shaderFill?.source,
    record?.shaderFill?.code,
    record?.shaderData?.source,
    record?.shaderData?.code,
    record?.shaderData?.wgsl,
    record?.shaderData?.script,
    typeof record?.shaderData === 'string' ? undefined : record?.shaderData,
  ]
  for (const value of values) {
    if (typeof value === 'string' && value.trim()) return value
  }
  return undefined
}

function uniformsOf(record: any): ShaderUniform[] | undefined {
  const raw = record?.shaderUniforms ?? record?.shaderParams ?? record?.shader?.uniforms ?? record?.shader?.params
  if (raw === undefined) return undefined
  if (Array.isArray(raw)) {
    return raw.filter(item => item && typeof item === 'object' && !Array.isArray(item)).slice(0, 16).map(item => {
      const u = item as Record<string, unknown>
      if (typeof u.key !== 'string' && typeof u.name !== 'string') return undefined
      const key = String(u.key ?? u.name)
      const type = (typeof u.type === 'string' ? u.type : 'float') as ShaderUniformType
      const value = u.value ?? defaultUniformValue(type)
      return {
        key,
        ...(typeof u.label === 'string' ? { label: u.label } : {}),
        type,
        value,
        ...(typeof u.min === 'number' ? { min: u.min } : {}),
        ...(typeof u.max === 'number' ? { max: u.max } : {}),
        ...(typeof u.step === 'number' ? { step: u.step } : {}),
      } as ShaderUniform
    }).filter((item): item is ShaderUniform => item !== undefined)
  }
  if (raw && typeof raw === 'object') {
    const out: ShaderUniform[] = []
    for (const [key, value] of Object.entries(raw as Record<string, unknown>).slice(0, 16)) {
      if (typeof value === 'number' && Number.isFinite(value)) out.push({ key, type: 'float', value })
      else if (typeof value === 'boolean') out.push({ key, type: 'bool', value })
      else if (typeof value === 'string' && /^#[0-9a-fA-F]{6}(?:[0-9a-fA-F]{2})?$/.test(value)) out.push({ key, type: 'color', value })
      else if (Array.isArray(value) && value.length >= 2 && value.length <= 4 && value.every(item => typeof item === 'number' && Number.isFinite(item))) {
        out.push({ key, type: (['vec2', 'vec3', 'vec4'] as const)[value.length - 2], value: value.slice() })
      }
    }
    return out
  }
  return undefined
}

export function figShaderFromRecord(record: any): ShaderDefinition | undefined {
  if (!record || typeof record !== 'object') return undefined
  if (typeof record.shaderData === 'string') {
    try {
      const parsed = JSON.parse(record.shaderData)
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed) && !shaderError(parsed)) return parsed as ShaderDefinition
    } catch (error) { void error }
  }
  const source = sourceOf(record)
  if (!source) return undefined
  const rawName = record.shaderName ?? record?.shader?.name ?? record.name
  const name = typeof rawName === 'string' && rawName.trim() && rawName.length <= 200 ? rawName.trim() : 'Imported Shader'
  const rawId = record.shaderId ?? record?.shader?.id
  const rawVersion = record.shaderVersion ?? record?.shader?.version
  const version = typeof rawVersion === 'string' && rawVersion.trim() && rawVersion.length <= 128 ? rawVersion.trim() : undefined
  const id = typeof rawId === 'string' && /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(rawId) ? rawId : deriveShaderId(`${version ?? ''}\u0000${source}`)
  try {
    const uniforms = uniformsOf(record)
    const shader = makeShaderDefinition({
      id,
      name,
      ...(version ? { version } : {}),
      source,
      ...(uniforms ? { uniforms } : {}),
    })
    return shaderError(shader) ? undefined : shader
  } catch {
    return undefined
  }
}

/** True when the paint can be faithfully imported into the local shader model. */
export function isImportableFigShaderPaint(record: any): boolean {
  return figShaderFromRecord(record) !== undefined
}

export function figShaderPaint(record: any, color: string, blend?: Paint['blend']): Paint | undefined {
  const shader = figShaderFromRecord(record)
  if (!shader) return undefined
  const rawOpacity = record?.opacity
  const mappedBlend = blend as string | undefined
  return {
    ...paint(color, 'shader'),
    shader,
    opacity: typeof rawOpacity === 'number' && Number.isFinite(rawOpacity) ? Math.max(0, Math.min(1, rawOpacity)) : 1,
    visible: record?.visible !== false,
    blend: mappedBlend && mappedBlend !== 'normal' && mappedBlend !== 'pass-through' ? mappedBlend as Paint['blend'] : 'normal',
  }
}

export function figShaderEffect(record: any, color: string, blend?: Blend): Effect | undefined {
  const shader = figShaderFromRecord(record)
  if (!shader) return undefined
  const rawOpacity = record?.opacity ?? record?.color?.a
  const mappedBlend = blend as string | undefined
  return {
    ...effect('shader'),
    shader,
    opacity: typeof rawOpacity === 'number' && Number.isFinite(rawOpacity) ? Math.max(0, Math.min(1, rawOpacity)) : 1,
    visible: record?.visible !== false,
    color,
    ...(mappedBlend && mappedBlend !== 'normal' && mappedBlend !== 'pass-through' ? { blend: mappedBlend as Blend } : {}),
  }
}

export function isFigShaderEffectRecord(record: any): boolean {
  return record?.type === 'SHADER' || record?.type === 'SHADER_FILL' ||
    record?.shader != null || record?.shaderFill != null || record?.shaderCode != null ||
    record?.shaderData != null || record?.shaderProgram != null
}

/** Handle one FIG effect entry that carries shader metadata. Returns undefined
 * for ordinary effects so the caller continues its own mapping, and [] when a
 * shader effect is invalid (preserving the explicit unsupported diagnostic). */
export function figShaderEffects(record: any, color: string, blend?: Blend, note?: (message: string) => void, warn?: (message: string) => void): Effect[] | undefined {
  if (!isFigShaderEffectRecord(record)) return undefined
  const mapped = figShaderEffect(record, color, blend)
  if (!mapped) {
    note?.('unsupported_feature:figma_shader_fill')
    warn?.('FIG 着色器效果暂不能绘制，已跳过')
    return []
  }
  return [mapped]
}
