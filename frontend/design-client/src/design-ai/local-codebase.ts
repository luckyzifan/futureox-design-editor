/**
 * Pure-local local-codebase scanning and visual editing primitives.
 *
 * The renderer receives bounded text files picked by the user (host picker or
 * directory input); this module never touches the filesystem, runs Node APIs,
 * or executes project code. It extracts a compact component/token manifest for
 * Make Kits and applies deterministic visual token edits back to the source
 * text for preview and optional host-authorized writes.
 */
import type { CodeConnectMapping } from '../code-connect'
import type { MakeKitCodeComponent, MakeKitCodeConnectLink } from './make-kits-types'

export const LOCAL_CODEBASE_LIMITS = Object.freeze({
  maxFiles: 128,
  maxFileBytes: 512 * 1024,
  maxTotalBytes: 4 * 1024 * 1024,
  maxComponents: 120,
  maxTokens: 160,
  maxExports: 24,
  maxProps: 32,
  maxDependencies: 100,
  sourceExcerptChars: 4000,
  editValueChars: 160,
})

const CODE_EXTENSIONS = new Set([
  'ts', 'tsx', 'js', 'jsx', 'mjs', 'cjs', 'vue', 'svelte', 'css', 'scss', 'less',
  'html', 'htm', 'json', 'md', 'markdown', 'txt',
])
const STYLE_EXTENSIONS = new Set(['css', 'scss', 'less', 'html', 'htm', 'vue', 'svelte', 'js', 'jsx', 'ts', 'tsx'])
const COMPONENT_EXTENSIONS = new Set(['tsx', 'jsx', 'ts', 'js', 'mjs', 'cjs', 'vue', 'svelte'])
const SKIP_SEGMENTS = new Set([
  'node_modules', '.git', '.svn', '.hg', 'dist', 'build', 'out', 'coverage', '.next',
  '.nuxt', '.output', '.turbo', '.cache', 'target', 'vendor', '__snapshots__', 'public',
])
const SKIP_FILES = new Set(['package-lock.json', 'npm-shrinkwrap.json', 'yarn.lock', 'pnpm-lock.yaml', 'bun.lock', 'bun.lockb'])

export type LocalCodeFile = { path: string; content: string }

export type LocalCodeComponent = MakeKitCodeComponent & {
  sourceExcerpt: string
}

export type LocalCodebaseToken = {
  name: string
  value: string
  kind: 'color' | 'length' | 'font' | 'other'
  files: string[]
}

export type LocalCodebaseManifest = {
  rootName: string
  packageName: string
  packageVersion: string
  dependencies: Array<{ name: string; version: string }>
  devDependencies: Array<{ name: string; version: string }>
  scripts: Array<{ name: string; command: string }>
  components: LocalCodeComponent[]
  tokens: LocalCodebaseToken[]
  filesScanned: number
  bytesScanned: number
  skipped: number
  truncated: boolean
}

function cleanPath(input: string): string | null {
  if (typeof input !== 'string') return null
  const normalized = input.replace(/\\/g, '/').replace(/^\.\//, '').replace(/\/+/g, '/').trim()
  if (!normalized || normalized.length > 240 || normalized.startsWith('/') || normalized.startsWith('~')) return null
  if (normalized.includes('\0') || /^[A-Za-z]:/.test(normalized)) return null
  const segments = normalized.split('/')
  if (segments.some(segment => !segment || segment === '.' || segment === '..' || segment.includes(':'))) return null
  if (segments.some(segment => SKIP_SEGMENTS.has(segment) || segment.startsWith('.'))) return null
  if (SKIP_FILES.has(segments[segments.length - 1].toLowerCase())) return null
  return normalized
}

function extensionOf(filePath: string): string {
  const name = filePath.slice(filePath.lastIndexOf('/') + 1)
  const dot = name.lastIndexOf('.')
  return dot > 0 ? name.slice(dot + 1).toLowerCase() : ''
}

function baseName(filePath: string): string {
  const slash = filePath.lastIndexOf('/')
  return slash >= 0 ? filePath.slice(slash + 1) : filePath
}

function stemOf(filePath: string): string {
  const name = baseName(filePath)
  const dot = name.lastIndexOf('.')
  return dot > 0 ? name.slice(0, dot) : name
}

function byteLength(text: string): number {
  return new TextEncoder().encode(text).byteLength
}

function safeExcerpt(text: string, max = LOCAL_CODEBASE_LIMITS.sourceExcerptChars): string {
  if (text.length <= max) return text
  const end = max > 0 && max < text.length && text.charCodeAt(max - 1) >= 0xd800 && text.charCodeAt(max - 1) <= 0xdbff ? max - 1 : max
  return text.slice(0, end)
}

function asStringRecord(value: unknown, maxEntries: number): Record<string, string> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return {}
  const out: Record<string, string> = {}
  for (const [key, raw] of Object.entries(value as Record<string, unknown>).slice(0, maxEntries)) {
    if (!key || key.length > 120 || !/^[A-Za-z0-9@_./:-]+$/.test(key)) continue
    if (typeof raw !== 'string' || raw.length > 240) continue
    out[key] = raw
  }
  return out
}

function parsePackageJson(files: readonly LocalCodeFile[]): Pick<LocalCodebaseManifest, 'packageName' | 'packageVersion' | 'dependencies' | 'devDependencies' | 'scripts'> {
  const candidates = files.filter(file => file.path === 'package.json' || file.path.endsWith('/package.json'))
  const rootPackage = candidates.find(file => file.path === 'package.json') ?? candidates.sort((a, b) => a.path.length - b.path.length)[0]
  const empty = { packageName: '', packageVersion: '', dependencies: [], devDependencies: [], scripts: [] }
  if (!rootPackage) return empty
  let parsed: unknown
  try { parsed = JSON.parse(rootPackage.content) } catch { return empty }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return empty
  const record = parsed as Record<string, unknown>
  const packageName = typeof record.name === 'string' ? record.name.trim().slice(0, 120) : ''
  const packageVersion = typeof record.version === 'string' ? record.version.trim().slice(0, 60) : ''
  const toRows = (value: unknown) => {
    const map = asStringRecord(value, LOCAL_CODEBASE_LIMITS.maxDependencies)
    return Object.entries(map).sort(([a], [b]) => a.localeCompare(b)).map(([name, version]) => ({ name, version }))
  }
  const scripts = Object.entries(asStringRecord(record.scripts, 40)).map(([name, command]) => ({ name, command }))
  return { packageName, packageVersion, dependencies: toRows(record.dependencies), devDependencies: toRows(record.devDependencies), scripts }
}

function classifyToken(name: string, value: string): LocalCodebaseToken['kind'] {
  const lowerName = name.toLowerCase()
  const trimmed = value.trim()
  if (/^(#|rgb\(|rgba\(|hsl\(|hsla\(|oklch\(|oklab\(|color\()/i.test(trimmed) || /(color|bg|background|foreground|border|fill|stroke|text)/.test(lowerName)) {
    if (/^(#|rgb|hsl|oklch|oklab|color\()/i.test(trimmed)) return 'color'
  }
  if (/^-?\d*\.?\d+(px|rem|em|%|pt|vh|vw)$/i.test(trimmed) || /(radius|spacing|gap|padding|margin|size|width|height)/.test(lowerName)) return 'length'
  if (/(font|leading|tracking|line-height|letter-spacing)/.test(lowerName)) return 'font'
  return 'other'
}

function extractTokens(file: LocalCodeFile, tokens: Map<string, LocalCodebaseToken>) {
  const ext = extensionOf(file.path)
  if (!STYLE_EXTENSIONS.has(ext)) return
  const pattern = /(--[A-Za-z0-9_-]{1,80})\s*:\s*([^;{}\r\n]{1,160});/g
  for (const match of file.content.matchAll(pattern)) {
    if (tokens.size >= LOCAL_CODEBASE_LIMITS.maxTokens) return
    const name = match[1]
    const value = match[2].trim()
    if (!name || !value) continue
    const existing = tokens.get(name)
    if (existing) {
      if (!existing.files.includes(file.path)) existing.files.push(file.path)
      continue
    }
    tokens.set(name, { name, value, kind: classifyToken(name, value), files: [file.path] })
  }
}

function extractExports(content: string): string[] {
  const names = new Set<string>()
  const patterns = [
    /\bexport\s+(?:default\s+)?(?:async\s+)?function\s+([A-Za-z_$][\w$]*)/g,
    /\bexport\s+(?:default\s+)?class\s+([A-Za-z_$][\w$]*)/g,
    /\bexport\s+(?:const|let|var)\s+([A-Za-z_$][\w$]*)/g,
    /\bexport\s*\{([^}]+)\}\s*(?:from\b)?/g,
  ]
  for (const pattern of patterns) {
    for (const match of content.matchAll(pattern)) {
      if (pattern.source.includes('\\{')) {
        for (const part of match[1].split(',')) {
          const alias = part.trim().split(/\s+as\s+/).pop()
          if (alias && /^[A-Za-z_$][\w$]*$/.test(alias)) names.add(alias)
          if (names.size >= LOCAL_CODEBASE_LIMITS.maxExports) return [...names]
        }
      } else if (match[1]) {
        names.add(match[1])
        if (names.size >= LOCAL_CODEBASE_LIMITS.maxExports) return [...names]
      }
    }
  }
  return [...names]
}

function parseFieldNames(block: string, max = LOCAL_CODEBASE_LIMITS.maxProps): string[] {
  const fields: string[] = []
  const seen = new Set<string>()
  for (const rawLine of block.split(/[\n;]/)) {
    const line = rawLine.trim().replace(/^readonly\s+/, '').replace(/^\/\/.*$/, '').trim()
    if (!line || line.startsWith('/*') || line.startsWith('*')) continue
    const match = /^([A-Za-z_$][\w$]*)(\?)?\s*:/.exec(line)
    if (match && !seen.has(match[1])) {
      seen.add(match[1])
      fields.push(match[1])
      if (fields.length >= max) break
    }
  }
  return fields
}

function extractProps(content: string): string[] {
  const found = new Set<string>()
  for (const match of content.matchAll(/(?:interface|type)\s+[A-Za-z0-9_]*Props\s*(?:=\s*)?\{([^}]*)\}/g)) {
    for (const field of parseFieldNames(match[1])) found.add(field)
  }
  for (const match of content.matchAll(/function\s+[A-Z][A-Za-z0-9_]*\s*\(\s*\{([^}]*)\}/g)) {
    for (const part of match[1].split(',')) {
      const name = part.trim().split(/[:=]/)[0]?.trim()
      if (name && /^[A-Za-z_$][\w$]*$/.test(name)) found.add(name)
    }
  }
  for (const match of content.matchAll(/defineProps\s*<\s*\{([^}]*)\}/g)) {
    for (const field of parseFieldNames(match[1])) found.add(field)
  }
  for (const match of content.matchAll(/export\s+let\s+([A-Za-z_$][\w$]*)/g)) {
    if (match[1]) found.add(match[1])
  }
  return [...found].slice(0, LOCAL_CODEBASE_LIMITS.maxProps)
}

function extractComponents(file: LocalCodeFile, limit: number): LocalCodeComponent[] {
  const ext = extensionOf(file.path)
  if (!COMPONENT_EXTENSIONS.has(ext)) return []
  const stem = stemOf(file.path)
  const exports = extractExports(file.content)
  const props = extractProps(file.content)
  const excerpt = safeExcerpt(file.content.trim())
  if (ext === 'vue' || ext === 'svelte') {
    return [{
      name: stem.slice(0, 120) || 'Component',
      path: file.path,
      kind: ext,
      exports: exports.length ? exports : [stem.slice(0, 120) || 'Component'],
      props,
      source: excerpt,
      sourceExcerpt: excerpt,
    }]
  }
  const pascalExports = exports.filter(name => /^[A-Z]/.test(name))
  const hasJsx = /<[A-Z][A-Za-z0-9_.]*[\s/>]/.test(file.content) || /\bReact\.createElement\b/.test(file.content) || /\bjsx\b/.test(file.content)
  const componentNames = pascalExports.length > 0
    ? pascalExports
    : hasJsx && /^[A-Z]/.test(stem) ? [stem] : []
  return componentNames.slice(Math.max(0, limit)).map(name => ({
    name: name.slice(0, 120),
    path: file.path,
    kind: ext === 'tsx' || ext === 'jsx' ? 'react' : ext === 'ts' || ext === 'js' || ext === 'mjs' || ext === 'cjs' ? 'javascript' : ext,
    exports: exports.slice(0, LOCAL_CODEBASE_LIMITS.maxExports),
    props: props.slice(0, LOCAL_CODEBASE_LIMITS.maxProps),
    source: excerpt,
    sourceExcerpt: excerpt,
  }))
}

/** Scan bounded local codebase text files. Unsupported/hidden/binary files are
 * skipped honestly and reported as truncation metadata, never executed. */
export function scanLocalCodebase(
  inputFiles: readonly LocalCodeFile[],
  options: { rootName?: string; limits?: Partial<Record<keyof typeof LOCAL_CODEBASE_LIMITS, number>> } = {},
): LocalCodebaseManifest {
  const limits = { ...LOCAL_CODEBASE_LIMITS, ...(options.limits ?? {}) }
  const cleaned: LocalCodeFile[] = []
  let skipped = 0
  let truncated = false
  let bytesScanned = 0
  for (const raw of inputFiles) {
    if (cleaned.length >= limits.maxFiles) {
      truncated = true
      break
    }
    if (!raw || typeof raw.path !== 'string' || typeof raw.content !== 'string') {
      skipped += 1
      continue
    }
    const filePath = cleanPath(raw.path)
    if (!filePath) {
      skipped += 1
      continue
    }
    if (!CODE_EXTENSIONS.has(extensionOf(filePath))) {
      skipped += 1
      continue
    }
    if (raw.content.includes('\0')) {
      skipped += 1
      continue
    }
    const size = byteLength(raw.content)
    if (size > limits.maxFileBytes) {
      skipped += 1
      truncated = true
      continue
    }
    if (bytesScanned + size > limits.maxTotalBytes) {
      truncated = true
      break
    }
    bytesScanned += size
    cleaned.push({ path: filePath, content: raw.content.replace(/\r\n?/g, '\n') })
  }
  const packageInfo = parsePackageJson(cleaned)
  const tokenMap = new Map<string, LocalCodebaseToken>()
  const components: LocalCodeComponent[] = []
  for (const file of cleaned) {
    extractTokens(file, tokenMap)
    if (components.length < limits.maxComponents) {
      const found = extractComponents(file, 0)
      for (const component of found) {
        if (components.length >= limits.maxComponents) {
          truncated = true
          break
        }
        components.push(component)
      }
    }
  }
  const rootName = String(options.rootName || packageInfo.packageName || 'local-codebase').replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, 120) || 'local-codebase'
  return {
    rootName,
    ...packageInfo,
    components,
    tokens: [...tokenMap.values()],
    filesScanned: cleaned.length,
    bytesScanned,
    skipped,
    truncated,
  }
}

/** Normalize browser directory input (with webkitRelativePath) into bounded
 * text files, stripping the chosen root folder from reported paths. */
export async function localCodeFilesFromBrowser(
  files: readonly { name: string; webkitRelativePath?: string; size?: number }[],
  readers: { readText: (file: unknown) => Promise<string> },
  rawFiles: readonly unknown[] = files,
): Promise<LocalCodeFile[]> {
  const out: LocalCodeFile[] = []
  let total = 0
  let root = ''
  for (let index = 0; index < files.length && out.length < LOCAL_CODEBASE_LIMITS.maxFiles; index += 1) {
    const file = files[index]
    if (!file) continue
    const rawPath = (file.webkitRelativePath || file.name || '').replace(/\\/g, '/')
    if (!rawPath) continue
    if (!root && rawPath.includes('/')) root = rawPath.split('/')[0]
    const relative = root && rawPath.startsWith(`${root}/`) ? rawPath.slice(root.length + 1) : rawPath
    const clean = cleanPath(relative)
    if (!clean || !CODE_EXTENSIONS.has(extensionOf(clean))) continue
    if (typeof file.size === 'number' && file.size > LOCAL_CODEBASE_LIMITS.maxFileBytes) continue
    let content: string
    try { content = await readers.readText(rawFiles[index] ?? file) } catch { continue }
    if (typeof content !== 'string' || content.includes('\0')) continue
    const size = byteLength(content)
    if (size > LOCAL_CODEBASE_LIMITS.maxFileBytes || total + size > LOCAL_CODEBASE_LIMITS.maxTotalBytes) continue
    total += size
    out.push({ path: clean, content })
  }
  return out.sort((a, b) => a.path.localeCompare(b.path))
}

export function validateVisualTokenValue(value: string): boolean {
  if (typeof value !== 'string') return false
  const trimmed = value.trim()
  if (!trimmed || trimmed.length > LOCAL_CODEBASE_LIMITS.editValueChars) return false
  if (/[\r\n;{}<>]/.test(trimmed)) return false
  if (/expression\s*\(|javascript:|@import|url\s*\(/i.test(trimmed)) return false
  return true
}

export type VisualCodeEdit = { kind: 'token'; tokenName: string; value: string }

export type VisualCodeEditResult =
  | { ok: true; files: LocalCodeFile[]; changedFiles: string[]; applied: number }
  | { ok: false; code: 'invalid_edit' | 'token_not_found' | 'content_too_large'; message: string }

/** Apply deterministic CSS custom-property edits across the bounded files.
 * Only the declaration value changes; styles, comments, and source layout stay
 * untouched. Invalid tokens/values fail closed without partial mutation. */
export function applyVisualTokenEdits(
  files: readonly LocalCodeFile[],
  edits: readonly VisualCodeEdit[],
): VisualCodeEditResult {
  if (!Array.isArray(edits) || edits.length === 0) {
    return { ok: false, code: 'invalid_edit', message: 'No visual edits were supplied.' }
  }
  const normalized: Array<{ tokenName: string; value: string }> = []
  for (const edit of edits) {
    if (!edit || edit.kind !== 'token' || typeof edit.tokenName !== 'string' || !/^--[A-Za-z0-9_-]{1,80}$/.test(edit.tokenName)) {
      return { ok: false, code: 'invalid_edit', message: 'Token names must start with -- and contain only letters, digits, _ or -.' }
    }
    if (!validateVisualTokenValue(edit.value)) {
      return { ok: false, code: 'invalid_edit', message: 'Token value contains unsupported characters.' }
    }
    normalized.push({ tokenName: edit.tokenName, value: edit.value.trim() })
  }
  let applied = 0
  const changedFiles: string[] = []
  const next = files.map(file => {
    let content = file.content
    for (const edit of normalized) {
      const escaped = edit.tokenName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
      const pattern = new RegExp(`(${escaped}\\s*:\\s*)([^;{}\\r\\n]+)(;)`, 'g')
      let changed = false
      content = content.replace(pattern, (_match, prefix: string, _old: string, suffix: string) => {
        changed = true
        applied += 1
        return `${prefix}${edit.value}${suffix}`
      })
      if (changed && !changedFiles.includes(file.path)) changedFiles.push(file.path)
    }
    if (byteLength(content) > LOCAL_CODEBASE_LIMITS.maxFileBytes) return file
    return content === file.content ? file : { ...file, content }
  })
  if (applied === 0) {
    return { ok: false, code: 'token_not_found', message: 'No matching local CSS custom property was found for that token.' }
  }
  if (next.some((file, index) => byteLength(file.content) > LOCAL_CODEBASE_LIMITS.maxFileBytes && file.content !== files[index].content)) {
    return { ok: false, code: 'content_too_large', message: 'The edited source file exceeds the local code size bound.' }
  }
  return { ok: true, files: next, changedFiles, applied }
}

/** Derive a small preview palette from the current token list. */
export function visualPreviewPalette(tokens: readonly LocalCodebaseToken[]): {
  colors: LocalCodebaseToken[]
  lengths: LocalCodebaseToken[]
  fonts: LocalCodebaseToken[]
} {
  return {
    colors: tokens.filter(token => token.kind === 'color').slice(0, 12),
    lengths: tokens.filter(token => token.kind === 'length').slice(0, 12),
    fonts: tokens.filter(token => token.kind === 'font').slice(0, 8),
  }
}

/** Match Code Connect mappings to components in a scanned local codebase.
 * Canvas node ids stay in the mapping; no filesystem path is invented. */
export function linkLocalComponentsToCodeConnect(
  manifest: Pick<LocalCodebaseManifest, 'components'>,
  mappings: readonly CodeConnectMapping[],
): MakeKitCodeConnectLink[] {
  const links: MakeKitCodeConnectLink[] = []
  const seen = new Set<string>()
  for (const mapping of mappings) {
    const target = mapping.componentName.trim().toLowerCase()
    const source = mapping.source.trim().toLowerCase()
    const match = manifest.components.find(component => {
      const name = component.name.toLowerCase()
      return name === target || source.includes(component.path.toLowerCase()) || source.includes(name) || component.path.toLowerCase().endsWith(`/${target}.tsx`) || component.path.toLowerCase().endsWith(`/${target}.ts`) || component.path.toLowerCase().endsWith(`/${target}.jsx`) || component.path.toLowerCase().endsWith(`/${target}.vue`) || component.path.toLowerCase().endsWith(`/${target}.svelte`)
    })
    if (!match) continue
    const key = `${match.path}\u0000${mapping.nodeId}\u0000${mapping.label}`
    if (seen.has(key)) continue
    seen.add(key)
    links.push({
      componentName: match.name,
      path: match.path,
      nodeId: mapping.nodeId,
      label: mapping.label,
      source: mapping.source,
      ...(mapping.snippet ? { snippet: mapping.snippet.slice(0, 2000) } : {}),
    })
  }
  return links
}

/** Pick the local component currently linked to the canvas selection through
 * Code Connect, for bidirectional canvas/local preview navigation. */
export function localComponentForCanvasNode(
  manifest: Pick<LocalCodebaseManifest, 'components'>,
  links: readonly MakeKitCodeConnectLink[],
  nodeId: string | null | undefined,
): LocalCodeComponent | null {
  if (!nodeId) return null
  const link = links.find(item => item.nodeId === nodeId)
  if (!link) return null
  return manifest.components.find(component => component.path === link.path && component.name === link.componentName) ?? null
}

/** Pick the canvas node linked to a local component (reverse direction). */
export function canvasNodeForLocalComponent(
  links: readonly MakeKitCodeConnectLink[],
  component: Pick<LocalCodeComponent, 'name' | 'path'> | null | undefined,
): string | null {
  if (!component) return null
  const link = links.find(item => item.path === component.path && item.componentName === component.name)
  return link ? link.nodeId : null
}
