/** Local, host-bounded WGSL shader definitions for fill/effect authoring.
 *
 * A shader is inert document data. It never embeds a URL, network capability,
 * or host function. The source uses a restricted fragment-only WGSL contract
 * that the host wraps with its own fixed uniform binding (`futureox`) and a
 * bounded fullscreen pipeline. Validation is fail-closed and shared by model
 * admission, import, the parameter inspector and the local GPU preview. */

export const SHADER_MAX_SOURCE_CHARS = 16384
export const SHADER_MAX_UNIFORMS = 16
export const SHADER_MAX_ID_CHARS = 128
export const SHADER_MAX_NAME_CHARS = 200
export const SHADER_MAX_VERSION_CHARS = 128
export const SHADER_MAX_NUMBER = 1e7
export const SHADER_UNIFORM_VEC4S = SHADER_MAX_UNIFORMS
export const SHADER_UNIFORM_BUFFER_BYTES = (4 + SHADER_UNIFORM_VEC4S * 4) * 4
export const SHADER_ENTRY_DEFAULT = 'main'

export type ShaderUniformType = 'float' | 'int' | 'bool' | 'color' | 'vec2' | 'vec3' | 'vec4'

export type ShaderUniform = {
  key: string
  label?: string
  type: ShaderUniformType
  value: number | boolean | number[] | string
  min?: number
  max?: number
  step?: number
}

export type ShaderDefinition = {
  id: string
  name: string
  version?: string
  language: 'wgsl'
  entryPoint?: string
  source: string
  uniforms?: ShaderUniform[]
}

export type ShaderTarget = {
  kind: 'fill' | 'effect'
  nodeId: string
  field: 'fills' | 'strokes' | 'effects' | 'style' | 'animation'
  index?: number
}

const HEX_COLOR = /^#(?:[0-9a-fA-F]{3,4}|[0-9a-fA-F]{6}|[0-9a-fA-F]{8})$/
const SHADER_ID = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/
const WGSL_IDENTIFIER = /^[A-Za-z_][A-Za-z0-9_]{0,63}$/
const RESERVED_IDENTIFIERS = new Set([
  'alias', 'break', 'case', 'const', 'const_assert', 'continue', 'continuing', 'default', 'diagnostic',
  'discard', 'else', 'enable', 'false', 'fn', 'for', 'if', 'let', 'loop', 'override', 'requires',
  'return', 'struct', 'switch', 'true', 'var', 'while', 'futureox',
])
// WGSL reserved words that are also easy to collide with helpers/types.
const KEYWORDS = new Set([
  'array', 'bool', 'f16', 'f32', 'i32', 'u32', 'vec2', 'vec3', 'vec4', 'mat2x2', 'mat3x3', 'mat4x4',
  'fn', 'var', 'let', 'const', 'return', 'if', 'else', 'switch', 'case', 'default', 'struct', 'futureox',
])
const UNIFORM_TYPES = new Set<ShaderUniformType>(['float', 'int', 'bool', 'color', 'vec2', 'vec3', 'vec4'])
const UNIFORM_KEYS = new Set(['key', 'label', 'type', 'value', 'min', 'max', 'step'])
const SHADER_KEYS = new Set(['id', 'name', 'version', 'language', 'entryPoint', 'source', 'uniforms'])
const VECTOR_SIZE: Record<'vec2' | 'vec3' | 'vec4', number> = { vec2: 2, vec3: 3, vec4: 4 }

const wellFormed = (value: string) => {
  for (let i = 0; i < value.length; i++) {
    const c = value.charCodeAt(i)
    if (c >= 0xd800 && c <= 0xdbff) {
      const next = value.charCodeAt(++i)
      if (!(next >= 0xdc00 && next <= 0xdfff)) return false
    } else if (c >= 0xdc00 && c <= 0xdfff) return false
  }
  return true
}

/** Remove WGSL line and nested block comments; returns null for unterminated
 * block comments so validation fails closed instead of compiling a prefix. */
export function stripWgslComments(source: string): string | null {
  let out = ''
  let i = 0
  while (i < source.length) {
    const ch = source[i], next = source[i + 1]
    if (ch === '/' && next === '/') {
      i += 2
      while (i < source.length && source[i] !== '\n') i++
      out += ' '
      continue
    }
    if (ch === '/' && next === '*') {
      let depth = 1
      i += 2
      while (i < source.length && depth > 0) {
        if (source[i] === '/' && source[i + 1] === '*') { depth++; i += 2; continue }
        if (source[i] === '*' && source[i + 1] === '/') { depth--; i += 2; continue }
        i++
      }
      if (depth !== 0) return null
      out += ' '
      continue
    }
    out += ch
    i++
  }
  return out
}

function balancedDelimiters(source: string): boolean {
  const stack: string[] = []
  const pairs: Record<string, string> = { ')': '(', ']': '[', '}': '{' }
  // Comments are already removed. String literals are not part of the WGSL
  // contract, so quotes are rejected before delimiter scanning.
  for (const ch of source) {
    if (ch === '(' || ch === '[' || ch === '{') stack.push(ch)
    else if (ch === ')' || ch === ']' || ch === '}') {
      if (stack.pop() !== pairs[ch]) return false
    }
  }
  return stack.length === 0
}

const FORBIDDEN_WGSL: readonly [RegExp, string][] = [
  [/@\s*(?:vertex|compute|group|binding|workgroup_size|id)\b/, 'vertex, compute and explicit resource bindings are host-owned'],
  [/@\s*location\s*\(\s*[1-9]\d*\s*\)/, 'only the single @location(0) fragment interface is admitted'],
  [/\b(?:storage|workgroup|uniform)\b/, 'storage, workgroup and user uniform declarations are not admitted'],
  [/\bvar\s*</, 'address-space template declarations are not admitted'],
  [/\b(?:texture_\w+|textureSample\w*|textureLoad|textureStore|textureDimensions|textureNumLevels)\b/, 'texture and sampler access is not admitted'],
  [/\b(?:atomic\w*|ptr\s*<|workgroupBarrier|storageBarrier|discard)\b/, 'atomics, pointers, barriers and discard are not admitted'],
  [/\b(?:loop|while|for|continuing)\b/, 'unbounded loops are not admitted'],
  [/\b(?:break|continue)\b/, 'loop control flow is not admitted'],
  [/\b(?:enable|requires|diagnostic|const_assert)\b/, 'module directives are not admitted'],
  [/\b(?:struct|alias)\b/, 'module type declarations are not admitted'],
  [/'|"/, 'WGSL string literals are not admitted'],
  [/`|\$\{/, 'template/script delimiters are not admitted'],
]

/**
 * Validate the restricted fragment shader contract. The caller's source must
 * define exactly one `@fragment` function with the fixed `@location(0)`
 * `vec2<f32>` input and `@location(0) vec4<f32>` output. It may call helper
 * functions and read the host uniform `futureox` (`resolution`, `time`,
 * `params: array<vec4<f32>, 16>`). All other resources are rejected.
 */
export function shaderSourceError(source: unknown, entryPoint = SHADER_ENTRY_DEFAULT): string | undefined {
  if (typeof source !== 'string' || !source.trim()) return '着色器源码不能为空'
  if (source.length > SHADER_MAX_SOURCE_CHARS) return `着色器源码超过 ${SHADER_MAX_SOURCE_CHARS} 字符上限`
  if (!wellFormed(source)) return '着色器源码包含无效 Unicode 字符'
  if (/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(source)) return '着色器源码包含不允许的控制字符'
  const stripped = stripWgslComments(source)
  if (stripped === null) return '着色器源码包含未闭合的注释'
  if (/[^\u0009\u000a\u000d\u0020-\u007e\u0080-\uffff]/.test(stripped)) return '着色器源码包含不允许的字符'
  if (!balancedDelimiters(stripped)) return '着色器源码括号不匹配'
  for (const [pattern, reason] of FORBIDDEN_WGSL) if (pattern.test(stripped)) return `着色器源码不被允许：${reason}`
  if (typeof entryPoint !== 'string' || !WGSL_IDENTIFIER.test(entryPoint) ||
      RESERVED_IDENTIFIERS.has(entryPoint) || KEYWORDS.has(entryPoint))
    return '着色器入口名称无效'
  const fragments = [...stripped.matchAll(/@\s*fragment\s+fn\s+([A-Za-z_][A-Za-z0-9_]*)\s*\(/g)]
  if (fragments.length !== 1) return '着色器源码必须且只能定义一个 @fragment 函数'
  if (fragments[0][1] !== entryPoint) return `着色器入口必须是 ${entryPoint}`
  const entry = new RegExp(
    `@\\s*fragment\\s+fn\\s+${entryPoint}\\s*\\(\\s*@\\s*location\\s*\\(\\s*0\\s*\\)\\s*([A-Za-z_][A-Za-z0-9_]*)\\s*:\\s*vec2\\s*<\\s*f32\\s*>\\s*\\)\\s*->\\s*@\\s*location\\s*\\(\\s*0\\s*\\)\\s*vec4\\s*<\\s*f32\\s*>\\s*\\{`,
  )
  if (!entry.test(stripped)) return '着色器入口必须接收 @location(0) vec2<f32> 并返回 @location(0) vec4<f32>'
  // At least one return feeding the fragment output is required; the compiler
  // still checks types, and the CPU reference evaluator rejects unsupported
  // statements at preview time. Keep this quick structural check content-free.
  if (!/\breturn\b/.test(stripped)) return '着色器入口必须返回颜色'
  return undefined
}

export function defaultUniformValue(type: ShaderUniformType): number | boolean | number[] | string {
  if (type === 'bool') return false
  if (type === 'color') return '#ffffff'
  if (type === 'vec2') return [0, 0]
  if (type === 'vec3') return [0, 0, 0]
  if (type === 'vec4') return [0, 0, 0, 1]
  return 0
}

function uniformNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) && Math.abs(value) <= SHADER_MAX_NUMBER
}

export function shaderUniformError(uniform: unknown, index: number): string | undefined {
  if (!uniform || typeof uniform !== 'object' || Array.isArray(uniform)) return `着色器参数 ${index + 1} 无效`
  const u = uniform as Record<string, unknown>
  const keys = Object.keys(u)
  if (keys.some(key => !UNIFORM_KEYS.has(key))) return `着色器参数 ${index + 1} 包含未知字段`
  if (typeof u.key !== 'string' || !WGSL_IDENTIFIER.test(u.key) || RESERVED_IDENTIFIERS.has(u.key) || KEYWORDS.has(u.key))
    return `着色器参数 ${index + 1} 的 key 必须是合法 WGSL 标识符`
  if (u.label !== undefined && (typeof u.label !== 'string' || !u.label.trim() || u.label.length > 120 ||
      !wellFormed(u.label) || /[\u0000-\u001f\u007f]/.test(u.label)))
    return `着色器参数 ${index + 1} 的 label 无效`
  if (typeof u.type !== 'string' || !UNIFORM_TYPES.has(u.type as ShaderUniformType)) return `着色器参数 ${index + 1} 的类型无效`
  const type = u.type as ShaderUniformType
  if (!Object.hasOwn(u, 'value')) return `着色器参数 ${index + 1} 缺少 value`
  if (type === 'float') {
    if (!uniformNumber(u.value)) return `着色器参数 ${u.key} 需要有限数值`
    if (u.min !== undefined && !uniformNumber(u.min)) return `着色器参数 ${u.key} 的 min 无效`
    if (u.max !== undefined && !uniformNumber(u.max)) return `着色器参数 ${u.key} 的 max 无效`
    if (u.step !== undefined && (!uniformNumber(u.step) || (u.step as number) <= 0)) return `着色器参数 ${u.key} 的 step 无效`
    const min = u.min as number | undefined, max = u.max as number | undefined
    if (min !== undefined && max !== undefined && min > max) return `着色器参数 ${u.key} 的 min 大于 max`
    if ((min !== undefined && (u.value as number) < min) || (max !== undefined && (u.value as number) > max))
      return `着色器参数 ${u.key} 超出范围`
  } else if (type === 'int') {
    if (typeof u.value !== 'number' || !Number.isInteger(u.value) || Math.abs(u.value) > SHADER_MAX_NUMBER)
      return `着色器参数 ${u.key} 需要整数`
    if (u.min !== undefined && !uniformNumber(u.min)) return `着色器参数 ${u.key} 的 min 无效`
    if (u.max !== undefined && !uniformNumber(u.max)) return `着色器参数 ${u.key} 的 max 无效`
    if (u.step !== undefined && (!uniformNumber(u.step) || (u.step as number) <= 0)) return `着色器参数 ${u.key} 的 step 无效`
    const min = u.min as number | undefined, max = u.max as number | undefined
    if (min !== undefined && max !== undefined && min > max) return `着色器参数 ${u.key} 的 min 大于 max`
    if ((min !== undefined && (u.value as number) < min) || (max !== undefined && (u.value as number) > max))
      return `着色器参数 ${u.key} 超出范围`
  } else if (type === 'bool') {
    if (u.min !== undefined || u.max !== undefined || u.step !== undefined) return `着色器参数 ${u.key} 不支持 min/max/step`
    if (typeof u.value !== 'boolean') return `着色器参数 ${u.key} 需要布尔值`
  } else if (type === 'color') {
    if (u.min !== undefined || u.max !== undefined || u.step !== undefined) return `着色器参数 ${u.key} 不支持 min/max/step`
    if (typeof u.value !== 'string' || !HEX_COLOR.test(u.value)) return `着色器参数 ${u.key} 需要十六进制颜色`
  } else {
    if (u.min !== undefined || u.max !== undefined || u.step !== undefined) return `着色器参数 ${u.key} 不支持 min/max/step`
    const size = VECTOR_SIZE[type as 'vec2' | 'vec3' | 'vec4']
    if (!Array.isArray(u.value) || u.value.length !== size) {
      return `着色器参数 ${u.key} 需要 ${size} 个有限数值`
    }
    for (let i = 0; i < size; i++) {
      if (!Object.hasOwn(u.value, i) || !uniformNumber(u.value[i])) {
        return `着色器参数 ${u.key} 需要 ${size} 个有限数值`
      }
    }
  }
  return undefined
}

export function shaderUniforms(shader: ShaderDefinition): readonly ShaderUniform[] {
  return Array.isArray(shader.uniforms) ? shader.uniforms : []
}

export function shaderError(value: unknown): string | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return '着色器定义无效'
  const s = value as Record<string, unknown>
  if (Object.keys(s).some(key => !SHADER_KEYS.has(key))) return '着色器定义包含未知字段'
  if (typeof s.id !== 'string' || !SHADER_ID.test(s.id)) return '着色器 id 无效'
  if (typeof s.name !== 'string' || !s.name.trim() || s.name.length > SHADER_MAX_NAME_CHARS ||
      !wellFormed(s.name) || /[\u0000-\u001f\u007f]/.test(s.name))
    return '着色器名称无效'
  if (s.version !== undefined && (typeof s.version !== 'string' || !s.version.trim() ||
      s.version.length > SHADER_MAX_VERSION_CHARS || !wellFormed(s.version) || /[\u0000-\u001f\u007f]/.test(s.version)))
    return '着色器版本无效'
  if (s.language !== 'wgsl') return '仅支持 wgsl 着色器语言'
  if (s.entryPoint !== undefined && (typeof s.entryPoint !== 'string' || !WGSL_IDENTIFIER.test(s.entryPoint) ||
      RESERVED_IDENTIFIERS.has(s.entryPoint) || KEYWORDS.has(s.entryPoint)))
    return '着色器入口名称无效'
  const entry = typeof s.entryPoint === 'string' ? s.entryPoint : SHADER_ENTRY_DEFAULT
  const sourceProblem = shaderSourceError(s.source, entry)
  if (sourceProblem) return sourceProblem
  if (s.uniforms !== undefined) {
    if (!Array.isArray(s.uniforms) || s.uniforms.length > SHADER_MAX_UNIFORMS)
      return `着色器参数最多 ${SHADER_MAX_UNIFORMS} 项`
    const keys = new Set<string>()
    for (let i = 0; i < s.uniforms.length; i++) {
      const problem = shaderUniformError(s.uniforms[i], i)
      if (problem) return problem
      const key = (s.uniforms[i] as ShaderUniform).key
      if (keys.has(key)) return `着色器参数 ${key} 重复`
      keys.add(key)
    }
  }
  return undefined
}

export function assertShaderDefinition(value: unknown): asserts value is ShaderDefinition {
  const problem = shaderError(value)
  if (problem) throw new Error(`着色器无效：${problem}`)
}

/** Normalize a locally created shader definition: fills omitted defaults and
 * preserves the caller's source/parameter values after validation. */
export function normalizeShaderDefinition(value: ShaderDefinition): ShaderDefinition {
  const entryPoint = value.entryPoint ?? SHADER_ENTRY_DEFAULT
  const uniforms = shaderUniforms(value).map(u => ({
    key: u.key,
    ...(u.label !== undefined ? { label: u.label } : {}),
    type: u.type,
    value: Array.isArray(u.value) ? [...u.value] : u.value,
    ...(u.min !== undefined ? { min: u.min } : {}),
    ...(u.max !== undefined ? { max: u.max } : {}),
    ...(u.step !== undefined ? { step: u.step } : {}),
  }))
  const normalized: ShaderDefinition = {
    id: value.id,
    name: value.name.trim(),
    ...(value.version !== undefined ? { version: value.version.trim() } : {}),
    language: 'wgsl',
    entryPoint,
    source: value.source,
    ...(uniforms.length ? { uniforms } : {}),
  }
  assertShaderDefinition(normalized)
  return normalized
}

export function hexToRgba(value: string): [number, number, number, number] {
  const match = HEX_COLOR.exec(value)
  if (!match) return [1, 1, 1, 1]
  const hex = value.slice(1)
  const expand = (part: string) => part.length === 1 ? parseInt(part + part, 16) / 255 : parseInt(part, 16) / 255
  if (hex.length <= 4) {
    return [expand(hex[0]), expand(hex[1]), expand(hex[2]), hex.length === 4 ? expand(hex[3]) : 1]
  }
  return [expand(hex.slice(0, 2)), expand(hex.slice(2, 4)), expand(hex.slice(4, 6)), hex.length === 8 ? expand(hex.slice(6, 8)) : 1]
}

/** Pack document uniforms into the fixed host uniform block:
 * `resolution: vec2<f32>, time: f32, _pad: f32, params: array<vec4<f32>, 16>`. */
export function packShaderUniforms(shader: ShaderDefinition, resolution: [number, number], time = 0): Float32Array {
  const data = new Float32Array(4 + SHADER_UNIFORM_VEC4S * 4)
  data[0] = Number.isFinite(resolution[0]) ? Math.max(1, Math.min(8192, resolution[0])) : 1
  data[1] = Number.isFinite(resolution[1]) ? Math.max(1, Math.min(8192, resolution[1])) : 1
  data[2] = Number.isFinite(time) ? Math.max(0, Math.min(3600, time)) : 0
  const safeNumber = (value: unknown): number => {
    const num = Number(value)
    return Number.isFinite(num) ? Math.max(-SHADER_MAX_NUMBER, Math.min(SHADER_MAX_NUMBER, num)) : 0
  }
  const uniforms = shaderUniforms(shader)
  for (let i = 0; i < uniforms.length && i < SHADER_MAX_UNIFORMS; i++) {
    const u = uniforms[i], at = 4 + i * 4
    if (u.type === 'float') data[at] = safeNumber(u.value)
    else if (u.type === 'int') data[at] = Math.trunc(safeNumber(u.value))
    else if (u.type === 'bool') data[at] = u.value === true ? 1 : 0
    else if (u.type === 'color') {
      const [r, g, b, a] = hexToRgba(String(u.value))
      data[at] = r; data[at + 1] = g; data[at + 2] = b; data[at + 3] = a
    } else if (Array.isArray(u.value)) {
      for (let c = 0; c < u.value.length && c < 4; c++) {
        data[at + c] = Object.hasOwn(u.value, c) ? safeNumber(u.value[c]) : 0
      }
    }
  }
  return data
}

/** Stable deterministic local id for an imported shader definition. */
export function deriveShaderId(seed: string): string {
  let hash = 0x811c9dc5
  for (let i = 0; i < seed.length; i++) {
    hash ^= seed.charCodeAt(i)
    hash = Math.imul(hash, 0x01000193)
  }
  return `shader-${(hash >>> 0).toString(16).padStart(8, '0')}`
}

export function makeShaderDefinition(input: {
  id?: string
  name?: string
  version?: string
  source: string
  entryPoint?: string
  uniforms?: ShaderUniform[]
}): ShaderDefinition {
  const source = input.source
  const fragment = /@\s*fragment\s+fn\s+([A-Za-z_][A-Za-z0-9_]*)/.exec(stripWgslComments(source) ?? source)
  const entryPoint = input.entryPoint ?? (fragment?.[1] === SHADER_ENTRY_DEFAULT ? SHADER_ENTRY_DEFAULT : fragment?.[1]) ?? SHADER_ENTRY_DEFAULT
  const id = input.id ?? deriveShaderId(`${entryPoint}\u0000${source}`)
  return normalizeShaderDefinition({
    id,
    name: input.name?.trim() || 'Shader',
    ...(input.version ? { version: input.version } : {}),
    language: 'wgsl',
    entryPoint,
    source,
    ...(input.uniforms?.length ? { uniforms: input.uniforms } : {}),
  })
}

/** Default locally authored shader used when a new shader fill/effect is
 * created from the inspector. */
export function defaultShaderDefinition(id = 'shader-default', name = 'Custom Shader'): ShaderDefinition {
  return makeShaderDefinition({
    id,
    name,
    uniforms: [{ key: 'intensity', label: 'Intensity', type: 'float', value: 1, min: 0, max: 4, step: 0.05 }],
    source: `@fragment fn main(@location(0) uv: vec2<f32>) -> @location(0) vec4<f32> {
  let strength = futureox.params[0].x;
  return vec4<f32>(uv.x * strength, uv.y * strength, 0.6, 1.0);
}`,
  })
}

/** Gallery of local starter shaders used by the inspector add menu. Every
 * starter is validated through the same admission path as user source. */
export const LOCAL_SHADER_TEMPLATES: readonly { id: string; name: string; kind: 'fill' | 'effect'; source: string; uniforms: ShaderUniform[] }[] = [
  {
    id: 'futureox-demo-uv',
    name: 'UV Gradient',
    kind: 'fill',
    uniforms: [{ key: 'intensity', label: 'Intensity', type: 'float', value: 1, min: 0, max: 4, step: 0.05 }],
    source: `@fragment fn main(@location(0) uv: vec2<f32>) -> @location(0) vec4<f32> {
  let strength = futureox.params[0].x;
  return vec4<f32>(uv.x * strength, uv.y * strength, 0.6, 1.0);
}`,
  },
  {
    id: 'futureox-demo-rings',
    name: 'Concentric Rings',
    kind: 'fill',
    uniforms: [
      { key: 'scale', label: 'Scale', type: 'float', value: 8, min: 1, max: 64, step: 0.5 },
      { key: 'ink', label: 'Ink', type: 'color', value: '#5b8cff' },
    ],
    source: `@fragment fn main(@location(0) uv: vec2<f32>) -> @location(0) vec4<f32> {
  let p = uv * 2.0 - vec2<f32>(1.0, 1.0);
  let d = length(p);
  let rings = fract(d * futureox.params[0].x);
  let ink = futureox.params[1];
  return vec4<f32>(ink.rgb * smoothstep(0.9, 0.45, rings), 1.0);
}`,
  },
]
