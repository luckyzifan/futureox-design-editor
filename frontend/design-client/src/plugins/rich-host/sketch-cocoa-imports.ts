import { PluginApiError } from './errors'
import { PLUGIN_LIMITS } from './limits'

const MAX_COCOA_IMPORT_DEPTH = 16
const encoder = new TextEncoder()

/**
 * Resolve a CocoaScript `@import 'rel/path'` target strictly within the
 * plugin's `Contents/Sketch/` root. Rejects absolute paths, traversal escaping
 * the script root, control characters, and missing files.
 */
function resolveCocoaImportTarget(
  fromPath: string,
  specifier: string,
  scriptFiles: ReadonlyMap<string, string>,
): string {
  const raw = specifier.trim().replaceAll('\\', '/')
  if (!raw || raw.length > 180 || raw.startsWith('/') || raw.includes('\0') || /[:\u0000-\u001f\u007f]/.test(raw)) {
    throw new PluginApiError('invalid_plugin', `Invalid Sketch @import path "${specifier}"`)
  }
  const slash = fromPath.lastIndexOf('/')
  const baseParts = slash < 0 ? [] : fromPath.slice(0, slash).split('/').filter(Boolean)
  const segments = raw.split('/')
  for (const segment of segments) {
    if (!segment || segment === '.') continue
    if (segment === '..') {
      if (baseParts.length === 0) {
        throw new PluginApiError('invalid_plugin', `Sketch @import "${specifier}" cannot escape Contents/Sketch`)
      }
      baseParts.pop()
    } else {
      baseParts.push(segment)
    }
  }
  if (baseParts.length === 0) {
    throw new PluginApiError('invalid_plugin', `Invalid Sketch @import path "${specifier}"`)
  }
  const normalized = baseParts.join('/')
  const candidates = [normalized, `${normalized}.js`, `${normalized}.cocoascript`, `${normalized}.sketchscript`]
  for (const candidate of candidates) {
    if (scriptFiles.has(candidate)) return candidate
  }
  throw new PluginApiError(
    'missing_source',
    `Sketch @import could not find "${specifier}" from "${fromPath}" (could not be found in Contents/Sketch)`,
  )
}

/**
 * Find CocoaScript `@import 'file'` / `@import "file"` directives outside of
 * JS/CocoaScript comments, string literals, and template literals.
 */
function scanCocoaImports(source: string): Array<{ start: number; end: number; specifier: string }> {
  const directives: Array<{ start: number; end: number; specifier: string }> = []
  let i = 0
  const len = source.length
  while (i < len) {
    const ch = source[i]
    // Single-line comment
    if (ch === '/' && source[i + 1] === '/') {
      i += 2
      while (i < len && source[i] !== '\n') i++
      continue
    }
    // Multi-line comment
    if (ch === '/' && source[i + 1] === '*') {
      i += 2
      while (i < len && !(source[i] === '*' && source[i + 1] === '/')) i++
      i = Math.min(len, i + 2)
      continue
    }
    // Single / double quoted string literal
    if (ch === "'" || ch === '"') {
      const quote = ch
      i++
      while (i < len && source[i] !== quote) {
        if (source[i] === '\\') i += 2
        else i++
      }
      i = Math.min(len, i + 1)
      continue
    }
    // Template literal
    if (ch === '`') {
      i++
      while (i < len && source[i] !== '`') {
        if (source[i] === '\\') i += 2
        else i++
      }
      i = Math.min(len, i + 1)
      continue
    }
    // Match `@import` only at token boundary (not preceded by identifier char)
    if (ch === '@' && source.startsWith('@import', i)) {
      const prev = i > 0 ? source[i - 1] : ''
      const afterKw = source[i + 7] ?? ''
      if (!/[A-Za-z0-9_$]/.test(prev) && (afterKw === ' ' || afterKw === '\t' || afterKw === "'" || afterKw === '"')) {
        let j = i + 7
        while (j < len && (source[j] === ' ' || source[j] === '\t')) j++
        const quote = source[j]
        if (quote === "'" || quote === '"') {
          const start = i
          j++
          let specifier = ''
          let closed = false
          while (j < len) {
            const c = source[j]
            if (c === '\n' || c === '\r') break
            if (c === '\\' && j + 1 < len) {
              specifier += source[j + 1]
              j += 2
              continue
            }
            if (c === quote) {
              j++
              closed = true
              break
            }
            specifier += c
            j++
          }
          if (closed) {
            while (j < len && (source[j] === ' ' || source[j] === '\t')) j++
            if (source[j] === ';') j++
            directives.push({ start, end: j, specifier })
            i = j
            continue
          }
        }
      }
    }
    i++
  }
  return directives
}

/**
 * Expand CocoaScript `@import` directives at bundle build time with bounded
 * depth, bounded total UTF-8 output bytes, strict Contents/Sketch/ confinement,
 * and include-once top-level lexical scope semantics (#4250).
 */
export function expandSketchCocoaImports(
  entryPath: string,
  scriptFiles: ReadonlyMap<string, string>,
  maxBytes = PLUGIN_LIMITS.mainBytes,
  maxDepth = MAX_COCOA_IMPORT_DEPTH,
): string {
  const source = scriptFiles.get(entryPath)
  if (source === undefined) {
    throw new PluginApiError('missing_source', `Missing Sketch script "${entryPath}"`)
  }
  if (!source.includes('@import')) return source

  const included = new Set<string>([entryPath])
  let budgetUsed = 0

  const expand = (filePath: string, code: string, depth: number): string => {
    if (depth > maxDepth) {
      throw new PluginApiError('invalid_plugin', `Sketch @import nesting exceeded maximum depth (${maxDepth})`)
    }
    const directives = scanCocoaImports(code)
    if (directives.length === 0) {
      budgetUsed += encoder.encode(code).byteLength
      if (budgetUsed > maxBytes) {
        throw new PluginApiError('plugin_too_large', `${entryPath} exceeds plugin script budget after @import expansion`)
      }
      return code
    }
    let out = ''
    let cursor = 0
    for (const directive of directives) {
      const slice = code.slice(cursor, directive.start)
      budgetUsed += encoder.encode(slice).byteLength
      if (budgetUsed > maxBytes) {
        throw new PluginApiError('plugin_too_large', `${entryPath} exceeds plugin script budget after @import expansion`)
      }
      out += slice
      const target = resolveCocoaImportTarget(filePath, directive.specifier, scriptFiles)
      if (!included.has(target)) {
        included.add(target)
        const targetCode = scriptFiles.get(target) ?? ''
        const expandedTarget = expand(target, targetCode, depth + 1)
        out += `\n/* @import ${JSON.stringify(target)} */\n${expandedTarget}\n`
      }
      cursor = directive.end
    }
    const tail = code.slice(cursor)
    budgetUsed += encoder.encode(tail).byteLength
    if (budgetUsed > maxBytes) {
      throw new PluginApiError('plugin_too_large', `${entryPath} exceeds plugin script budget after @import expansion`)
    }
    out += tail
    return out
  }

  return expand(entryPath, source, 0)
}
