/** Local authored shader library reads. Shader definitions are inert document
 * data; these read-only methods never call a remote service or mutate the
 * document. `shader.list`/`shader.get` mirror the Figma desktop shader names
 * through the local automation bridge. */
import { shaderError, shaderUniforms, type ShaderDefinition } from '../shader-model'
import { protectedPageIds } from '../fig-document'
import type { DesignDocument } from '../model'
import { AutomationError, type AutomationExtension } from './types'

const S = { type: 'string', minLength: 1, maxLength: 256 }
const MAX_SHADERS = 256
const MAX_COLLECTED_SHADERS = 4096

type ShaderUseKind = 'fill' | 'effect'
type ShaderEntry = { shader: ShaderDefinition; kinds: Set<ShaderUseKind>; usageCount: number }
type ShaderCollector = { entries: Map<string, ShaderEntry>; overflow: boolean }

function addShader(collector: ShaderCollector, shader: unknown, kind: ShaderUseKind) {
  if (!shader || typeof shader !== 'object' || shaderError(shader) !== undefined) return
  const def = shader as ShaderDefinition
  const key = `${def.id}\u0000${def.version ?? ''}`
  let entry = collector.entries.get(key)
  if (!entry) {
    if (collector.entries.size >= MAX_COLLECTED_SHADERS) {
      collector.overflow = true
      return
    }
    entry = { shader: def, kinds: new Set(), usageCount: 0 }
    collector.entries.set(key, entry)
  }
  entry.kinds.add(kind)
  entry.usageCount += 1
}

function scanPaints(collector: ShaderCollector, paints: unknown, kind: ShaderUseKind) {
  if (!Array.isArray(paints)) return
  for (const paint of paints) {
    if (!paint || typeof paint !== 'object') continue
    const p = paint as { kind?: unknown; shader?: unknown }
    if (p.kind === 'shader' && p.shader) addShader(collector, p.shader, kind)
  }
}

function scanStrokes(collector: ShaderCollector, strokes: unknown) {
  if (!Array.isArray(strokes)) return
  for (const stroke of strokes) {
    if (!stroke || typeof stroke !== 'object') continue
    const paint = (stroke as { paint?: unknown }).paint
    if (paint && typeof paint === 'object') {
      const p = paint as { kind?: unknown; shader?: unknown }
      if (p.kind === 'shader' && p.shader) addShader(collector, p.shader, 'fill')
    }
  }
}

function scanEffects(collector: ShaderCollector, effects: unknown) {
  if (!Array.isArray(effects)) return
  for (const effect of effects) {
    if (!effect || typeof effect !== 'object') continue
    const e = effect as { kind?: unknown; shader?: unknown }
    if (e.kind === 'shader' && e.shader) addShader(collector, e.shader, 'effect')
  }
}

function foreignStyleIds(doc: DesignDocument): Set<string> {
  const excluded = new Set<string>()
  const containers = doc.designSystem?.sketchContainers
  if (!containers || typeof containers !== 'object' || Array.isArray(containers)) return excluded
  const record = containers as Record<string, unknown>
  const installed = record.sketchInstalledStyles
  if (installed && typeof installed === 'object' && !Array.isArray(installed)) {
    for (const styleId of Object.keys(installed)) excluded.add(styleId)
  }
  for (const table of ['foreignLayerStyles', 'foreignTextStyles'] as const) {
    const rows = record[table]
    if (!Array.isArray(rows)) continue
    for (const row of rows) {
      if (!row || typeof row !== 'object') continue
      const local = (row as { localSharedStyle?: unknown }).localSharedStyle
      if (local && typeof local === 'object') {
        const id = (local as { do_objectID?: unknown }).do_objectID
        if (typeof id === 'string' && id) excluded.add(id)
      }
    }
  }
  return excluded
}

function collectDocumentShaderResult(doc: DesignDocument): { entries: ShaderEntry[]; overflow: boolean } {
  const collector: ShaderCollector = { entries: new Map(), overflow: false }
  const protectedPages = protectedPageIds(doc)
  const visibleNodes = new Set<string>()
  const stack: string[] = []
  for (const page of doc.pages) {
    if (protectedPages.has(page.id)) continue
    for (let i = page.children.length - 1; i >= 0; i -= 1) stack.push(page.children[i])
  }
  while (stack.length > 0) {
    const id = stack.pop()
    if (!id || visibleNodes.has(id)) continue
    const node = doc.nodes[id]
    if (!node) continue
    visibleNodes.add(id)
    for (let i = node.children.length - 1; i >= 0; i -= 1) stack.push(node.children[i])
    if (node.instanceOrigin) continue
    if (node.instance) {
      if (node.instance.overrides) {
        for (const override of Object.values(node.instance.overrides)) {
          if (!override || typeof override !== 'object') continue
          const fields = override as { fills?: unknown; strokes?: unknown; effects?: unknown }
          scanPaints(collector, fields.fills, 'fill')
          scanStrokes(collector, fields.strokes)
          scanEffects(collector, fields.effects)
        }
      }
      continue
    }
    scanPaints(collector, node.fills, 'fill')
    scanStrokes(collector, node.strokes)
    scanEffects(collector, node.effects)
  }
  const excludedStyles = foreignStyleIds(doc)
  const libraryKeys = new Set(Object.keys(doc.designSystem?.libraries ?? {}).map(key => key.toLowerCase()))
  for (const [styleId, style] of Object.entries(doc.designSystem?.styles ?? {})) {
    const slash = styleId.indexOf('/')
    const fromLibrary = slash > 0 && libraryKeys.has(styleId.slice(0, slash).toLowerCase())
    if (fromLibrary || excludedStyles.has(styleId)) continue
    if (style.kind === 'paint') scanPaints(collector, Array.isArray(style.value) ? style.value : [style.value], 'fill')
    else if (style.kind === 'effect') scanEffects(collector, Array.isArray(style.value) ? style.value : [style.value])
    scanStrokes(collector, style.strokes)
    scanEffects(collector, style.effects)
  }
  for (const clip of doc.animations ?? []) {
    if (protectedPages.has(clip.pageId)) continue
    for (const track of clip.tracks) {
      if (!visibleNodes.has(track.nodeId)) continue
      for (const keyframe of track.keyframes) {
        scanPaints(collector, keyframe.value.fills, 'fill')
        scanStrokes(collector, keyframe.value.strokes)
        scanEffects(collector, keyframe.value.effects)
      }
    }
  }
  const entries = [...collector.entries.values()].sort((a, b) => a.shader.id.localeCompare(b.shader.id) ||
    (a.shader.version ?? '').localeCompare(b.shader.version ?? ''))
  return { entries, overflow: collector.overflow }
}

export function collectDocumentShaders(doc: DesignDocument): ShaderEntry[] {
  return collectDocumentShaderResult(doc).entries
}

function kindLabel(entry: ShaderEntry): 'fill' | 'effect' | 'mixed' {
  if (entry.kinds.has('fill') && entry.kinds.has('effect')) return 'mixed'
  return entry.kinds.has('effect') ? 'effect' : 'fill'
}

function listShaders(document: DesignDocument, params: Record<string, unknown>) {
  if (params && typeof params === 'object' && Object.keys(params).length > 0)
    throw new AutomationError('invalid_params', 'shader.list takes no parameters')
  const { entries, overflow } = collectDocumentShaderResult(document)
  const shaders = entries.slice(0, MAX_SHADERS).map(entry => ({
    id: entry.shader.id,
    name: entry.shader.name,
    ...(entry.shader.version !== undefined ? { version: entry.shader.version } : {}),
    kind: kindLabel(entry),
    language: entry.shader.language,
    entryPoint: entry.shader.entryPoint ?? 'main',
    uniformCount: shaderUniforms(entry.shader).length,
    usageCount: entry.usageCount,
    sourceAvailable: true,
  }))
  return {
    format: 'futureox.local-shaders.v1',
    shaders,
    truncated: overflow || entries.length > MAX_SHADERS,
    note: 'Local authored WGSL shader definitions in this open document. Not Figma shader cloud library data.',
  }
}

function getShader(document: DesignDocument, params: Record<string, unknown>) {
  const keys = Object.keys(params ?? {})
  if (keys.some(key => !['id', 'version', 'includeSource'].includes(key)))
    throw new AutomationError('invalid_params', 'Unknown get_shader arguments')
  const id = params?.id
  if (typeof id !== 'string' || !id.trim() || id.length > 256)
    throw new AutomationError('invalid_params', 'id must be a nonempty string of at most 256 characters')
  if (params.version !== undefined && (typeof params.version !== 'string' || !params.version.trim() || params.version.length > 256))
    throw new AutomationError('invalid_params', 'version must be a nonempty string of at most 256 characters')
  if (params.includeSource !== undefined && typeof params.includeSource !== 'boolean')
    throw new AutomationError('invalid_params', 'includeSource must be a boolean')
  const entries = collectDocumentShaders(document)
  const entry = entries.find(item => item.shader.id === id && (params.version === undefined || (item.shader.version ?? '') === params.version))
  if (!entry) throw new AutomationError('not_found', `Shader ${id} was not found in the open local document`)
  const includeSource = params.includeSource !== false
  return {
    format: 'futureox.local-shader.v1',
    shader: {
      id: entry.shader.id,
      name: entry.shader.name,
      ...(entry.shader.version !== undefined ? { version: entry.shader.version } : {}),
      kind: kindLabel(entry),
      language: entry.shader.language,
      entryPoint: entry.shader.entryPoint ?? 'main',
      usageCount: entry.usageCount,
      uniformCount: shaderUniforms(entry.shader).length,
      ...(includeSource ? {
        source: entry.shader.source,
        uniforms: shaderUniforms(entry.shader).map(uniform => ({
          ...uniform,
          ...(Array.isArray(uniform.value) ? { value: [...uniform.value] } : {}),
        })),
      } : {}),
    },
  }
}

export const shaderExtensions: AutomationExtension[] = [
  {
    name: 'shader.list',
    description: 'List local authored WGSL shader definitions used by fills or effects in the open document.',
    mutates: false,
    inputSchema: { type: 'object', properties: {}, required: [], additionalProperties: false },
    execute: listShaders,
  },
  {
    name: 'shader.get',
    description: 'Read one local authored WGSL shader definition and its uniform parameters from the open document.',
    mutates: false,
    inputSchema: {
      type: 'object',
      properties: {
        id: S,
        version: { type: 'string', minLength: 1, maxLength: 256 },
        includeSource: { type: 'boolean' },
      },
      required: ['id'],
      additionalProperties: false,
    },
    execute: getShader,
  },
]
