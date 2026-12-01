// Relate npm packages to executable bytes using the source map actually
// referenced by the distributed chunk. Source paths are never opened.
import { SourceMap } from 'node:module'
import path from 'node:path'

function modulePackage(source) {
  if (typeof source !== 'string') return null
  const parts = source.replaceAll('\\', '/').split('/')
  const at = parts.lastIndexOf('node_modules')
  if (at < 0) return null
  const first = parts[at + 1]
  if (!first || first.startsWith('.')) return null
  const second = parts[at + 2]
  if (first.startsWith('@') && (!second || second.startsWith('.'))) return null
  return {
    name: first.startsWith('@') ? `${first}/${second}` : first,
    nested: parts.indexOf('node_modules') !== at,
  }
}

function referencedMap(chunk, output, files) {
  const directive =
    /(?:\/\/[#@]\s*sourceMappingURL=([^\s]+)|\/\*[#@]\s*sourceMappingURL=([^\s*]+)\s*\*\/)\s*$/.exec(output)
  const url = directive?.[1] ?? directive?.[2]
  if (!url) return undefined
  if (/^(?:[a-z][a-z\d+.-]*:|\/)|[\\?#]/i.test(url)) return null
  let local
  try {
    local = decodeURIComponent(url)
  } catch {
    return null
  }
  const resolved = path.posix.join(path.posix.dirname(chunk.path), local)
  const archive = chunk.path.indexOf('.asar/')
  if (archive >= 0 && !resolved.startsWith(chunk.path.slice(0, archive + 6))) return null
  const map = files.get(resolved)
  return map?.role === 'sourcemap' ? map : null
}

function mappedPackages(payload, output) {
  const sourceMap = new SourceMap(payload)
  const packages = new Map()
  const lines = output.split(/\r\n|[\r\n\u2028\u2029]/)
  for (let line = 0; line < lines.length; line++) {
    // Walk the mapped spans backwards, once per segment. An unused name in
    // sources[] alone cannot establish that the package contributed code.
    let column = lines[line].length - 1
    while (column >= 0) {
      const entry = sourceMap.findEntry(line, column)
      if (
        entry.generatedLine !== line ||
        !Number.isSafeInteger(entry.generatedColumn) ||
        entry.generatedColumn < 0 ||
        entry.generatedColumn > column
      )
        break
      const owner = modulePackage(entry.originalSource)
      if (owner) packages.set(owner.name, owner.nested || packages.get(owner.name) === true)
      column = entry.generatedColumn - 1
    }
  }
  return packages
}

export function bundleAttribution(content) {
  const files = new Map(content.map((file) => [file.path, file]))
  const byPackage = new Map()
  const invalidMaps = []
  const unavailableMaps = []
  for (const chunk of content) {
    if (chunk.role !== 'bundle' && chunk.role !== 'stylesheet') continue
    const output = chunk.text(Infinity)
    if (!output) continue
    const map = referencedMap(chunk, output, files)
    if (map === undefined) continue
    if (!map) {
      unavailableMaps.push(chunk.path)
      continue
    }
    try {
      const payload = JSON.parse(map.text(Infinity))
      if (
        payload?.version !== 3 ||
        (payload.file && path.posix.basename(payload.file) !== path.posix.basename(chunk.path)) ||
        !(
          Array.isArray(payload.sections) ||
          (Array.isArray(payload.sources) && typeof payload.mappings === 'string')
        )
      ) {
        throw Error('source map header or generated filename differs')
      }
      const artifact = {
        packagePath: chunk.path,
        sha256: chunk.sha256,
        bytes: chunk.bytes,
        mapPath: map.path,
        mapSha256: map.sha256,
      }
      for (const [name, nested] of mappedPackages(payload, output)) {
        if (!byPackage.has(name)) byPackage.set(name, [])
        byPackage.get(name).push(nested ? { ...artifact, nestedSources: true } : artifact)
      }
    } catch {
      invalidMaps.push(map.path)
    }
  }
  return { byPackage, invalidMaps, unavailableMaps }
}
