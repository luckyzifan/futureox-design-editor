/**
 * Make Kits: locally assembled design-system + spec + codebase context bundles.
 *
 * Everything is assembled and stored on this computer from the active document,
 * local Markdown specs, and user-selected local codebase files. Context injected
 * into a prompt is explicitly bounded and source-labeled.
 */
import type { Editor } from '../engine'
import type { DesignNode } from '../model'
import type { CodeConnectMapping } from '../code-connect'
import {
  listEffectiveVariablesForCollection,
  resolveCollectionVariableValue,
  type DesignSystem,
} from '../design-system'
import { collectVisibleUserNodes, extractDesignSystemFromCanvas } from './design-system-extract'
import { scanLocalCodebase, linkLocalComponentsToCodeConnect, type LocalCodeFile, type LocalCodebaseManifest } from './local-codebase'
import {
  MAKE_KIT_LIMITS,
  MAKE_KIT_VERSION,
  emptyMakeKitLibrary,
  type MakeKit,
  type MakeKitCodeComponent,
  type MakeKitCodebaseSnapshot,
  type MakeKitColor,
  type MakeKitLibraryComponent,
  type MakeKitLibrarySnapshot,
  type MakeKitSpec,
  type MakeKitVariable,
} from './make-kits-types'
import { truncateText } from './text-bounds'

export {
  MAKE_KIT_LIMITS,
  MAKE_KIT_VERSION,
  emptyMakeKitLibrary,
  summarizeMakeKit,
  type MakeKit,
  type MakeKitCodeComponent,
  type MakeKitCodebaseSnapshot,
  type MakeKitCodeConnectLink,
  type MakeKitLibrarySnapshot,
  type MakeKitSpec,
  type MakeKitSummary,
} from './make-kits-types'

function cleanText(value: unknown, max: number): string {
  return truncateText(String(value ?? '').replace(/\r\n?/g, '\n').replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, ' ').trim(), max)
}

function formatVariableValue(value: unknown): string {
  if (value === null || value === undefined) return ''
  if (typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') return String(value)
  try { return JSON.stringify(value) } catch { return '' }
}

function safeResolveVariable(
  system: DesignSystem,
  collectionId: string,
  variableId: string,
  activeModes: Record<string, string>,
): string | number | boolean | undefined {
  try {
    return resolveCollectionVariableValue(system, collectionId, variableId, activeModes)
  } catch {
    return undefined
  }
}

function fallbackLiteralVariableValue(variable: DesignSystem['variables'][string], activeMode: string): unknown {
  if (!variable.values || typeof variable.values !== 'object') return undefined
  const raw = Object.prototype.hasOwnProperty.call(variable.values, activeMode)
    ? variable.values[activeMode]
    : Object.values(variable.values)[0]
  if (raw && typeof raw === 'object' && 'alias' in raw) return undefined
  return raw
}

function nodeClassName(node: DesignNode): string {
  return node.componentSet ? 'component-set' : node.component ? 'component' : node.instance ? 'instance' : node.kind
}

/** Extract the active document's local design-system library into a Make Kit snapshot. */
export function extractMakeKitLibrary(editor: Editor): MakeKitLibrarySnapshot {
  const doc = editor.state.doc
  const extracted = extractDesignSystemFromCanvas(editor)
  const visibleNodes = collectVisibleUserNodes(doc)
  const colors: MakeKitColor[] = extracted.colors.map(color => ({ name: color.hex, value: color.hex, count: color.count }))
  const system = doc.designSystem
  const variables: MakeKitVariable[] = []
  if (system) {
    const activeModes = system.activeModes ?? {}
    const baseResolvedById = new Map<string, string | number | boolean | undefined>()
    for (const [id, variable] of Object.entries(system.variables ?? {})) {
      if (variables.length >= MAKE_KIT_LIMITS.maxVariables) break
      if (!variable || typeof variable.name !== 'string' || variable.hiddenFromPublishing === true) continue
      const col = system.collections?.[variable.collection]
      if (col?.hiddenFromPublishing === true) continue
      const collection = col?.name || variable.collection || ''
      const activeMode = activeModes[variable.collection] || col?.defaultMode || ''
      const resolved = safeResolveVariable(system, variable.collection, id, activeModes)
      baseResolvedById.set(id, resolved)
      const effectiveValue = resolved !== undefined ? resolved : fallbackLiteralVariableValue(variable, activeMode)
      variables.push({
        name: truncateText(`${collection ? `${collection}/` : ''}${variable.name}`, 160),
        collection: truncateText(collection, 80),
        kind: String(variable.kind || 'unknown'),
        value: truncateText(formatVariableValue(effectiveValue), 180),
      })
    }
    for (const [colId, col] of Object.entries(system.collections ?? {})) {
      if (variables.length >= MAKE_KIT_LIMITS.maxVariables) break
      if (!col || !col.extendsCollectionId || col.hiddenFromPublishing === true) continue
      let effectiveEntries: ReturnType<typeof listEffectiveVariablesForCollection>
      try {
        effectiveEntries = listEffectiveVariablesForCollection(system, colId)
      } catch {
        continue
      }
      const collectionName = col.name || colId
      for (const entry of effectiveEntries) {
        if (variables.length >= MAKE_KIT_LIMITS.maxVariables) break
        if (!entry.inherited || entry.variable.hiddenFromPublishing === true) continue
        const resolved = safeResolveVariable(system, colId, entry.id, activeModes)
        const sourceColHidden = system.collections?.[entry.sourceCollectionId]?.hiddenFromPublishing === true
        const differsFromBase = !baseResolvedById.has(entry.id) || !Object.is(resolved, baseResolvedById.get(entry.id))
        if (!entry.overridden && !sourceColHidden && !differsFromBase) continue
        variables.push({
          name: truncateText(`${collectionName ? `${collectionName}/` : ''}${entry.variable.name}`, 160),
          collection: truncateText(collectionName, 80),
          kind: String(entry.variable.kind || 'unknown'),
          value: truncateText(formatVariableValue(resolved), 180),
        })
      }
    }
  }
  const styles = system
    ? Object.values(system.styles ?? {})
      .filter(style => style && typeof style.name === 'string' && style.hiddenFromPublishing !== true)
      .slice(0, MAKE_KIT_LIMITS.maxStyles)
      .map(style => ({ name: truncateText(style.name, 160), kind: String(style.kind || 'other') }))
    : []
  const components: MakeKitLibraryComponent[] = []
  for (const node of visibleNodes) {
    if (!node || node.instanceOrigin) continue
    if (!node.component && !node.componentSet && !node.instance) continue
    if (components.length >= MAKE_KIT_LIMITS.maxLibraryComponents) break
    components.push({
      id: truncateText(node.id, 128),
      name: truncateText(node.name || node.id, 160),
      kind: nodeClassName(node),
      role: node.componentSet ? 'component-set' : node.component ? 'component' : 'instance',
    })
  }
  return {
    sourceDocumentName: truncateText(doc.name || 'Untitled', 160),
    extractedAt: Date.now(),
    colors: colors.slice(0, MAKE_KIT_LIMITS.maxColors),
    variables,
    styles,
    typography: {
      fonts: extracted.fontFamilies.slice(0, 8).map(font => truncateText(font, 120)),
      sizes: extracted.fontSizes.slice(0, 12).map(item => item.size),
    },
    components,
  }
}

export function buildMakeKitCodebase(
  manifest: LocalCodebaseManifest,
  mappings: readonly CodeConnectMapping[] = [],
  sourceFiles: readonly LocalCodeFile[] = [],
): MakeKitCodebaseSnapshot {
  const links = linkLocalComponentsToCodeConnect(manifest, mappings).slice(0, MAKE_KIT_LIMITS.maxCodeConnectLinks)
  const filesByPath = new Map(sourceFiles.map(file => [file.path, file.content]))
  const components: MakeKitCodeComponent[] = manifest.components
    .slice(0, MAKE_KIT_LIMITS.maxCodeComponents)
    .map(component => {
      const original = filesByPath.get(component.path)
      const source = cleanText(component.sourceExcerpt || original || component.source || '', 4000)
      return {
        name: truncateText(component.name, 120),
        path: truncateText(component.path, 240),
        kind: truncateText(component.kind, 40),
        exports: component.exports.slice(0, 24).map(value => truncateText(value, 120)),
        props: component.props.slice(0, 32).map(value => truncateText(value, 120)),
        ...(source ? { source } : {}),
      }
    })
  return {
    rootName: truncateText(manifest.rootName, 120),
    packageName: truncateText(manifest.packageName, 120),
    packageVersion: truncateText(manifest.packageVersion, 60),
    dependencies: manifest.dependencies.slice(0, MAKE_KIT_LIMITS.maxDependencies),
    devDependencies: manifest.devDependencies.slice(0, MAKE_KIT_LIMITS.maxDependencies),
    scripts: manifest.scripts.slice(0, 40),
    components,
    tokens: manifest.tokens.slice(0, 160).map(token => ({
      name: token.name,
      value: truncateText(token.value, 160),
      kind: token.kind,
      files: token.files.slice(0, 8).map(file => truncateText(file, 240)),
    })),
    codeConnect: links,
    filesScanned: manifest.filesScanned,
    bytesScanned: manifest.bytesScanned,
    skipped: manifest.skipped,
    truncated: manifest.truncated,
  }
}

export function makeKitCodebaseFromFiles(
  files: readonly LocalCodeFile[],
  options: { rootName?: string; mappings?: readonly CodeConnectMapping[] } = {},
): { manifest: LocalCodebaseManifest; codebase: MakeKitCodebaseSnapshot } {
  const manifest = scanLocalCodebase(files, { rootName: options.rootName })
  return { manifest, codebase: buildMakeKitCodebase(manifest, options.mappings ?? [], files) }
}

export function makeKitSpecFromText(title: string, content: string, tags: string[] = []): MakeKitSpec {
  return {
    id: `spec-${crypto.randomUUID()}`,
    title: cleanText(title, 160) || 'Spec',
    content: cleanText(content, MAKE_KIT_LIMITS.maxSpecChars),
    tags: tags.map(tag => cleanText(tag, 40)).filter(Boolean).slice(0, 12),
  }
}

export function createMakeKit(input: {
  id?: string
  name: string
  description?: string
  enabled?: boolean
  library?: MakeKitLibrarySnapshot | null
  specs?: readonly MakeKitSpec[]
  codebase?: MakeKitCodebaseSnapshot | null
  now?: number
}): MakeKit {
  const now = Number.isFinite(input.now) ? Number(input.now) : Date.now()
  const name = cleanText(input.name, MAKE_KIT_LIMITS.maxName) || 'Make Kit'
  const specs = (input.specs ?? []).slice(0, MAKE_KIT_LIMITS.maxSpecs).map(spec => ({
    id: cleanText(spec.id, 80) || `spec-${crypto.randomUUID()}`,
    title: cleanText(spec.title, 160) || 'Spec',
    content: truncateText(cleanText(spec.content, MAKE_KIT_LIMITS.maxSpecChars), MAKE_KIT_LIMITS.maxSpecChars),
    tags: (spec.tags ?? []).map(tag => cleanText(tag, 40)).filter(Boolean).slice(0, 12),
  }))
  let specChars = 0
  const boundedSpecs: MakeKitSpec[] = []
  for (const spec of specs) {
    if (specChars + spec.content.length > MAKE_KIT_LIMITS.maxSpecsTotalChars) {
      const remaining = Math.max(0, MAKE_KIT_LIMITS.maxSpecsTotalChars - specChars)
      if (remaining <= 0) break
      boundedSpecs.push({ ...spec, content: truncateText(spec.content, remaining) })
      specChars += remaining
      break
    }
    boundedSpecs.push(spec)
    specChars += spec.content.length
  }
  return {
    version: MAKE_KIT_VERSION,
    id: input.id && /^kit-[A-Za-z0-9_-]{4,80}$/.test(input.id) ? input.id : `kit-${crypto.randomUUID()}`,
    name,
    description: cleanText(input.description, MAKE_KIT_LIMITS.maxDescription),
    enabled: input.enabled !== false,
    createdAt: now,
    updatedAt: now,
    library: input.library ? cloneLibrary(input.library) : emptyMakeKitLibrary(),
    specs: boundedSpecs,
    codebase: input.codebase ? cloneCodebase(input.codebase) : null,
  }
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
}

function stringArray(value: unknown, maxItems: number, maxChars: number): string[] {
  if (!Array.isArray(value)) return []
  return value.slice(0, maxItems).map(item => cleanText(item, maxChars)).filter(Boolean)
}

function cloneLibrary(library: MakeKitLibrarySnapshot): MakeKitLibrarySnapshot {
  return {
    sourceDocumentName: cleanText(library.sourceDocumentName, 160),
    extractedAt: Number.isFinite(library.extractedAt) ? Math.max(0, Number(library.extractedAt)) : 0,
    colors: (library.colors ?? []).slice(0, MAKE_KIT_LIMITS.maxColors).map(color => ({
      name: cleanText(color.name, 160),
      value: cleanText(color.value, 80),
      ...(Number.isFinite(color.count) ? { count: Math.max(0, Math.floor(Number(color.count))) } : {}),
    })),
    variables: (library.variables ?? []).slice(0, MAKE_KIT_LIMITS.maxVariables).map(variable => ({
      name: cleanText(variable.name, 160),
      collection: cleanText(variable.collection, 80),
      kind: cleanText(variable.kind, 40),
      value: cleanText(variable.value, 180),
    })),
    styles: (library.styles ?? []).slice(0, MAKE_KIT_LIMITS.maxStyles).map(style => ({
      name: cleanText(style.name, 160),
      kind: cleanText(style.kind, 40),
    })),
    typography: {
      fonts: stringArray(library.typography?.fonts, 12, 120),
      sizes: Array.isArray(library.typography?.sizes)
        ? library.typography.sizes.slice(0, 16).filter(size => Number.isFinite(size) && size > 0 && size < 2000).map(Number)
        : [],
    },
    components: (library.components ?? []).slice(0, MAKE_KIT_LIMITS.maxLibraryComponents).map(component => ({
      id: cleanText(component.id, 128),
      name: cleanText(component.name, 160),
      kind: cleanText(component.kind, 40),
      role: component.role === 'component-set' || component.role === 'instance' ? component.role : 'component',
    })),
  }
}

function cloneCodebase(codebase: MakeKitCodebaseSnapshot): MakeKitCodebaseSnapshot {
  const rows = (value: unknown, max: number) => Array.isArray(value) ? value.slice(0, max).map(row => ({
    name: cleanText(isPlainRecord(row) ? row.name : '', 120),
    version: cleanText(isPlainRecord(row) ? row.version : '', 120),
  })).filter(row => row.name) : []
  return {
    rootName: cleanText(codebase.rootName, 120) || 'local-codebase',
    packageName: cleanText(codebase.packageName, 120),
    packageVersion: cleanText(codebase.packageVersion, 60),
    dependencies: rows(codebase.dependencies, MAKE_KIT_LIMITS.maxDependencies),
    devDependencies: rows(codebase.devDependencies, MAKE_KIT_LIMITS.maxDependencies),
    scripts: Array.isArray(codebase.scripts) ? codebase.scripts.slice(0, 40).map(script => ({
      name: cleanText(isPlainRecord(script) ? script.name : '', 80),
      command: cleanText(isPlainRecord(script) ? script.command : '', 240),
    })).filter(script => script.name) : [],
    components: (codebase.components ?? []).slice(0, MAKE_KIT_LIMITS.maxCodeComponents).map(component => ({
      name: cleanText(component.name, 120),
      path: cleanText(component.path, 240),
      kind: cleanText(component.kind, 40),
      exports: stringArray(component.exports, 24, 120),
      props: stringArray(component.props, 32, 120),
      ...(component.source ? { source: cleanText(component.source, 4000) } : {}),
    })),
    tokens: Array.isArray(codebase.tokens) ? codebase.tokens.slice(0, 160).map(token => ({
      name: cleanText(isPlainRecord(token) ? token.name : '', 120),
      value: cleanText(isPlainRecord(token) ? token.value : '', 160),
      kind: (isPlainRecord(token) && (token.kind === 'color' || token.kind === 'length' || token.kind === 'font') ? token.kind : 'other') as 'color' | 'length' | 'font' | 'other',
      files: stringArray(isPlainRecord(token) ? token.files : [], 8, 240),
    })).filter(token => token.name) : [],
    codeConnect: Array.isArray(codebase.codeConnect) ? codebase.codeConnect.slice(0, MAKE_KIT_LIMITS.maxCodeConnectLinks).map(link => ({
      componentName: cleanText(isPlainRecord(link) ? link.componentName : '', 120),
      path: cleanText(isPlainRecord(link) ? link.path : '', 240),
      nodeId: cleanText(isPlainRecord(link) ? link.nodeId : '', 128),
      label: cleanText(isPlainRecord(link) ? link.label : '', 128),
      source: cleanText(isPlainRecord(link) ? link.source : '', 2048),
      ...(isPlainRecord(link) && typeof link.snippet === 'string' && link.snippet ? { snippet: cleanText(link.snippet, 2000) } : {}),
    })).filter(link => link.componentName && link.nodeId) : [],
    filesScanned: Math.max(0, Math.floor(Number(codebase.filesScanned) || 0)),
    bytesScanned: Math.max(0, Math.floor(Number(codebase.bytesScanned) || 0)),
    skipped: Math.max(0, Math.floor(Number(codebase.skipped) || 0)),
    truncated: codebase.truncated === true,
  }
}

/** Strict normalization for persisted/local-storage Make Kits. Returns null for
 * malformed entries so a corrupt store never feeds unchecked prompt context. */
export function normalizeMakeKit(raw: unknown): MakeKit | null {
  if (!isPlainRecord(raw) || raw.version !== MAKE_KIT_VERSION) return null
  if (typeof raw.id !== 'string' || !/^kit-[A-Za-z0-9_-]{4,80}$/.test(raw.id)) return null
  if (typeof raw.name !== 'string' || !raw.name.trim() || raw.name.length > MAKE_KIT_LIMITS.maxName) return null
  if (typeof raw.description !== 'string' || raw.description.length > MAKE_KIT_LIMITS.maxDescription) return null
  if (typeof raw.enabled !== 'boolean' || typeof raw.createdAt !== 'number' || !Number.isFinite(raw.createdAt)) return null
  if (typeof raw.updatedAt !== 'number' || !Number.isFinite(raw.updatedAt)) return null
  if (!isPlainRecord(raw.library)) return null
  const rawLibrary = raw.library
  if (!Array.isArray(rawLibrary.colors) || !Array.isArray(rawLibrary.variables) || !Array.isArray(rawLibrary.styles) ||
      !Array.isArray(rawLibrary.components) || !isPlainRecord(rawLibrary.typography)) return null
  if (rawLibrary.colors.length > MAKE_KIT_LIMITS.maxColors || rawLibrary.variables.length > MAKE_KIT_LIMITS.maxVariables ||
      rawLibrary.styles.length > MAKE_KIT_LIMITS.maxStyles || rawLibrary.components.length > MAKE_KIT_LIMITS.maxLibraryComponents) return null
  if (!Array.isArray(raw.specs) || raw.specs.length > MAKE_KIT_LIMITS.maxSpecs) return null
  let specChars = 0
  for (const spec of raw.specs) {
    if (!isPlainRecord(spec) || typeof spec.id !== 'string' || typeof spec.title !== 'string' || typeof spec.content !== 'string' ||
        !Array.isArray(spec.tags) || spec.content.length > MAKE_KIT_LIMITS.maxSpecChars || spec.title.length > 160) return null
    specChars += spec.content.length
    if (specChars > MAKE_KIT_LIMITS.maxSpecsTotalChars) return null
  }
  if (raw.codebase !== null && raw.codebase !== undefined) {
    if (!isPlainRecord(raw.codebase) || !Array.isArray(raw.codebase.components) ||
        raw.codebase.components.length > MAKE_KIT_LIMITS.maxCodeComponents ||
        !raw.codebase.components.every(isPlainRecord) ||
        !Array.isArray(raw.codebase.dependencies) || !Array.isArray(raw.codebase.devDependencies) ||
        !Array.isArray(raw.codebase.scripts) || !Array.isArray(raw.codebase.tokens) ||
        !Array.isArray(raw.codebase.codeConnect)) return null
  }
  const library: MakeKitLibrarySnapshot = {
    sourceDocumentName: typeof rawLibrary.sourceDocumentName === 'string' ? rawLibrary.sourceDocumentName : '',
    extractedAt: typeof rawLibrary.extractedAt === 'number' && Number.isFinite(rawLibrary.extractedAt) ? rawLibrary.extractedAt : 0,
    colors: rawLibrary.colors.map(color => ({
      name: isPlainRecord(color) && typeof color.name === 'string' ? color.name : '',
      value: isPlainRecord(color) && typeof color.value === 'string' ? color.value : '',
      ...(isPlainRecord(color) && typeof color.count === 'number' && Number.isFinite(color.count) ? { count: color.count } : {}),
    })),
    variables: rawLibrary.variables.map(variable => ({
      name: isPlainRecord(variable) && typeof variable.name === 'string' ? variable.name : '',
      collection: isPlainRecord(variable) && typeof variable.collection === 'string' ? variable.collection : '',
      kind: isPlainRecord(variable) && typeof variable.kind === 'string' ? variable.kind : '',
      value: isPlainRecord(variable) && typeof variable.value === 'string' ? variable.value : '',
    })),
    styles: rawLibrary.styles.map(style => ({
      name: isPlainRecord(style) && typeof style.name === 'string' ? style.name : '',
      kind: isPlainRecord(style) && typeof style.kind === 'string' ? style.kind : '',
    })),
    typography: {
      fonts: Array.isArray(rawLibrary.typography.fonts) ? stringArray(rawLibrary.typography.fonts, 12, 120) : [],
      sizes: Array.isArray(rawLibrary.typography.sizes)
        ? rawLibrary.typography.sizes.slice(0, 16).filter(size => typeof size === 'number' && Number.isFinite(size) && size > 0 && size < 2000)
        : [],
    },
    components: rawLibrary.components.map(component => ({
      id: isPlainRecord(component) && typeof component.id === 'string' ? component.id : '',
      name: isPlainRecord(component) && typeof component.name === 'string' ? component.name : '',
      kind: isPlainRecord(component) && typeof component.kind === 'string' ? component.kind : '',
      role: isPlainRecord(component) && component.role === 'instance' ? 'instance' : isPlainRecord(component) && component.role === 'component-set' ? 'component-set' : 'component',
    })),
  }
  const specs: MakeKitSpec[] = raw.specs.map(spec => {
    const row = spec as Record<string, unknown>
    return {
      id: String(row.id),
      title: String(row.title),
      content: String(row.content),
      tags: Array.isArray(row.tags) ? stringArray(row.tags, 12, 40) : [],
    }
  })
  let codebase: MakeKitCodebaseSnapshot | null = null
  if (isPlainRecord(raw.codebase)) {
    const rawCodebase = raw.codebase as unknown as MakeKitCodebaseSnapshot
    codebase = cloneCodebase({
      rootName: typeof rawCodebase.rootName === 'string' ? rawCodebase.rootName : 'local-codebase',
      packageName: typeof rawCodebase.packageName === 'string' ? rawCodebase.packageName : '',
      packageVersion: typeof rawCodebase.packageVersion === 'string' ? rawCodebase.packageVersion : '',
      dependencies: Array.isArray(rawCodebase.dependencies) ? rawCodebase.dependencies : [],
      devDependencies: Array.isArray(rawCodebase.devDependencies) ? rawCodebase.devDependencies : [],
      scripts: Array.isArray(rawCodebase.scripts) ? rawCodebase.scripts : [],
      components: rawCodebase.components,
      tokens: Array.isArray(rawCodebase.tokens) ? rawCodebase.tokens : [],
      codeConnect: Array.isArray(rawCodebase.codeConnect) ? rawCodebase.codeConnect : [],
      filesScanned: typeof rawCodebase.filesScanned === 'number' ? rawCodebase.filesScanned : 0,
      bytesScanned: typeof rawCodebase.bytesScanned === 'number' ? rawCodebase.bytesScanned : 0,
      skipped: typeof rawCodebase.skipped === 'number' ? rawCodebase.skipped : 0,
      truncated: rawCodebase.truncated === true,
    })
  }
  return {
    version: MAKE_KIT_VERSION,
    id: raw.id,
    name: raw.name,
    description: raw.description,
    enabled: raw.enabled,
    createdAt: raw.createdAt,
    updatedAt: raw.updatedAt,
    library,
    specs,
    codebase,
  }
}

function contextSafe(value: string, max: number): string {
  return truncateText(
    String(value ?? '')
      .replace(/\r\n?/g, '\n')
      .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, ' ')
      .replace(/<\/make_kits\s*>/gi, '<\\/make_kits>')
      .trim(),
    max,
  )
}

function listPreview(items: string[], maxItems: number, maxChars: number): string {
  const shown = items.slice(0, maxItems).map(item => truncateText(item, maxChars))
  return items.length > maxItems ? `${shown.join('、')} …(+${items.length - maxItems})` : shown.join('、')
}

/** Render one bounded Make Kit context block for prompt injection. */
export function renderMakeKitContext(kit: MakeKit, maxChars: number = 6000): string {
  const lines: string[] = []
  lines.push(`## Make Kit: ${contextSafe(kit.name, 120)}`)
  if (kit.description) lines.push(contextSafe(kit.description, 500))
  const library = kit.library
  const libraryParts: string[] = []
  if (library.sourceDocumentName) libraryParts.push(`Source document: ${contextSafe(library.sourceDocumentName, 160)}`)
  if (library.colors.length) {
    libraryParts.push(`Colors: ${listPreview(library.colors.map(color => `${color.name}=${color.value}`), 16, 40)}`)
  }
  if (library.variables.length) {
    libraryParts.push(`Variables: ${listPreview(library.variables.map(variable => `${variable.name}=${variable.value} (${variable.kind})`), 20, 80)}`)
  }
  if (library.styles.length) {
    libraryParts.push(`Styles: ${listPreview(library.styles.map(style => `${style.name} (${style.kind})`), 20, 80)}`)
  }
  if (library.typography.fonts.length || library.typography.sizes.length) {
    const parts: string[] = []
    if (library.typography.fonts.length) parts.push(`fonts: ${library.typography.fonts.join(', ')}`)
    if (library.typography.sizes.length) parts.push(`sizes: ${library.typography.sizes.map(size => `${size}px`).join(', ')}`)
    libraryParts.push(`Typography: ${parts.join('; ')}`)
  }
  if (library.components.length) {
    libraryParts.push(`Components: ${listPreview(library.components.map(component => `${component.name} [${component.role}]`), 24, 80)}`)
  }
  if (libraryParts.length) {
    lines.push('### Local design library')
    lines.push(...libraryParts)
  }
  if (kit.specs.length) {
    lines.push('### Local design specs')
    for (const spec of kit.specs) {
      lines.push(`#### ${contextSafe(spec.title, 160)}`)
      if (spec.tags.length) lines.push(`Tags: ${spec.tags.join(', ')}`)
      lines.push(contextSafe(spec.content, MAKE_KIT_LIMITS.maxSpecChars))
    }
  }
  if (kit.codebase) {
    const codebase = kit.codebase
    lines.push(`### Local codebase: ${contextSafe(codebase.packageName || codebase.rootName, 120)}${codebase.packageVersion ? `@${contextSafe(codebase.packageVersion, 60)}` : ''}`)
    lines.push(`Scanned ${codebase.filesScanned} files${codebase.truncated ? ' (bounded/truncated)' : ''}.`)
    if (codebase.dependencies.length) {
      lines.push(`Dependencies: ${listPreview(codebase.dependencies.map(dep => `${dep.name}@${dep.version}`), 24, 60)}`)
    }
    if (codebase.components.length) {
      lines.push('Components:')
      for (const component of codebase.components.slice(0, 20)) {
        const props = component.props.length ? ` props: ${component.props.slice(0, 12).join(', ')}` : ''
        const exportsList = component.exports.length ? ` exports: ${component.exports.slice(0, 8).join(', ')}` : ''
        lines.push(`- ${contextSafe(component.name, 120)} (${contextSafe(component.path, 160)})${exportsList}${props}`)
      }
      if (codebase.components.length > 20) lines.push(`- …(${codebase.components.length - 20} more components)`)
      const sources = codebase.components.filter(component => component.source).slice(0, 6)
      for (const component of sources) {
        lines.push(`\`\`\`${contextSafe(component.path, 120)}`)
        lines.push(contextSafe(component.source ?? '', 1000))
        lines.push('```')
      }
    }
    if (codebase.tokens.length) {
      lines.push(`CSS tokens: ${listPreview(codebase.tokens.map(token => `${token.name}=${token.value}`), 24, 60)}`)
    }
    if (codebase.codeConnect.length) {
      lines.push('Code Connect mappings:')
      for (const link of codebase.codeConnect.slice(0, 20)) {
        lines.push(`- ${contextSafe(link.componentName, 120)} ↔ canvas node ${contextSafe(link.nodeId, 80)} (${contextSafe(link.source, 160)})`)
      }
    }
  }
  // Escape the complete block after assembling all fields, including lists,
  // labels and source snippets, before adding the outer trusted delimiters.
  return contextSafe(lines.join('\n'), maxChars)
}

/** Build one bounded prompt context block from attached Make Kits. */
export function buildMakeKitContext(kits: readonly MakeKit[], maxChars: number = MAKE_KIT_LIMITS.maxContextChars): string {
  const active = kits.filter(kit => kit.enabled).slice(0, MAKE_KIT_LIMITS.maxAttachedKits)
  if (!active.length) return ''
  const perKit = Math.max(1200, Math.floor(maxChars / active.length) - 80)
  const body = active.map(kit => renderMakeKitContext(kit, perKit)).filter(Boolean).join('\n\n')
  if (!body) return ''
  const bounded = body.length > maxChars - 80 ? truncateText(body, maxChars - 80) : body
  return `<make_kits>\n${bounded}\n</make_kits>`
}

export function buildMakeKitContextForIds(kits: readonly MakeKit[], ids: readonly string[]): string {
  const set = new Set(ids.slice(0, MAKE_KIT_LIMITS.maxAttachedKits))
  return buildMakeKitContext(kits.filter(kit => set.has(kit.id)))
}

/** Merge new library/spec/codebase pieces into an existing kit, preserving id. */
export function updateMakeKit(
  kit: MakeKit,
  patch: {
    name?: string
    description?: string
    enabled?: boolean
    library?: MakeKitLibrarySnapshot | null
    specs?: readonly MakeKitSpec[]
    codebase?: MakeKitCodebaseSnapshot | null
  },
): MakeKit {
  const next = createMakeKit({
    id: kit.id,
    name: patch.name ?? kit.name,
    description: patch.description ?? kit.description,
    enabled: patch.enabled ?? kit.enabled,
    library: patch.library === undefined ? kit.library : patch.library,
    specs: patch.specs === undefined ? kit.specs : patch.specs,
    codebase: patch.codebase === undefined ? kit.codebase : patch.codebase,
    now: Date.now(),
  })
  return { ...next, createdAt: kit.createdAt }
}

// Re-export helpers that UI modules expect from one place.
export { scanLocalCodebase, linkLocalComponentsToCodeConnect, type LocalCodeFile, type LocalCodebaseManifest } from './local-codebase'
