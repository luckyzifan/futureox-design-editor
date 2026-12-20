import { PLUGIN_LIMITS } from './limits'
import { PluginApiError } from './errors'

const IMPORT_LINE = /^[ \t]*@import[ \t]+(['"])([^'"]+)\1[ \t]*;?[ \t]*\r?$/gm

function normalizeImport(base: string, dependency: string): string {
  const clean = dependency.trim().replaceAll('\\', '/')
  if (!clean || clean.startsWith('/') || /[:\u0000-\u001f\u007f]/.test(clean)) throw new PluginApiError('invalid_plugin', 'Sketch @import must be a relative script path')
  const baseDir = base.slice(0, Math.max(0, base.lastIndexOf('/')))
  const parts = (baseDir ? baseDir.split('/') : []).concat(clean.split('/'))
  const out: string[] = []
  for (const part of parts) {
    if (!part || part === '.') continue
    if (part === '..') {
      if (!out.length) throw new PluginApiError('invalid_plugin', 'Sketch @import cannot leave the plugin script directory')
      out.pop()
    } else out.push(part)
  }
  return out.join('/')
}

/** CocoaScript's `@import 'file.js'` textually includes another command script.
 * Expand per root module once, skip the back edge of a cycle, and reject paths
 * that leave Contents/Sketch. This is preprocessing, not a module resolver. */
export function expandSketchImports(files: ReadonlyMap<string, string>): Map<string, string> {
  const expanded = new Map<string, string>()
  let total = 0
  const encoder = new TextEncoder()
  for (const root of files.keys()) {
    const included = new Set([root])
    const visit = (path: string, stack: Set<string>): string => {
      const source = files.get(path)
      if (source === undefined) throw new PluginApiError('missing_source', `Sketch @import could not find ${path}`)
      total += encoder.encode(source).byteLength
      if (total > PLUGIN_LIMITS.mainBytes || stack.size > 64)
        throw new PluginApiError('plugin_too_large', 'Expanded Sketch scripts exceed the host budget')
      return source.replace(IMPORT_LINE, (_line, _quote, dependency) => {
        const target = normalizeImport(path, String(dependency))
        const resolved = files.has(target) ? target : files.has(`${target}.js`) ? `${target}.js` : target
        if (stack.has(resolved)) return '\n'
        if (included.has(resolved)) return ''
        if (!files.has(resolved)) throw new PluginApiError('missing_source', `Sketch @import could not find ${String(dependency)} from ${path}`)
        included.add(resolved)
        stack.add(resolved)
        const text = visit(resolved, stack)
        stack.delete(resolved)
        return text
      })
    }
    expanded.set(root, visit(root, new Set([root])))
  }
  return expanded
}
