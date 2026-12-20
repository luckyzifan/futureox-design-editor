import { readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { rolldown } from 'rolldown'

const clientRoot = fileURLToPath(new URL('../..', import.meta.url))

/** Minimal Vite-compatible `?raw` import support for standalone Rolldown probes. */
export const rawImportPlugin = {
  name: 'futureox-raw-import',
  resolveId(source, importer) {
    if (!source.endsWith('?raw') || !source.startsWith('.') || !importer) return null
    return resolve(dirname(importer), source.slice(0, -4)) + '?raw'
  },
  load(id) {
    if (!id.endsWith('?raw')) return null
    return `export default ${JSON.stringify(readFileSync(id.slice(0, -4), 'utf8'))}`
  },
}

/** Bundle one dev/check probe with the Rolldown already installed for Vite. */
export async function bundleProbe({
  input,
  platform = 'browser',
  define,
  jsx,
  format = 'esm',
  name,
  sourcemap = false,
  modules,
  moduleTypes,
  plugins = [],
}) {
  const bundle = await rolldown({
    cwd: clientRoot,
    input,
    platform,
    ...(modules ? { resolve: { modules } } : {}),
    ...(moduleTypes ? { moduleTypes } : {}),
    ...(define || jsx ? { transform: { ...(define ? { define } : {}), ...(jsx ? { jsx } : {}) } } : {}),
    plugins: [rawImportPlugin, ...plugins],
    logLevel: 'silent',
  })
  try {
    const output = await bundle.generate({
      format,
      ...(name ? { name } : {}),
      sourcemap,
      codeSplitting: false,
    })
    const chunk = output.output.find(item => item.type === 'chunk')
    if (!chunk) throw Error('Bundler produced no JavaScript chunk')
    return chunk.code
  } finally {
    await bundle.close()
  }
}
