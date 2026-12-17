// Bundle the Electron host entry graph into single-file startup artifacts.
// Run under Bun (build.mjs invokes it with the pinned bun executable):
//   bun scripts/bundle-host.mjs [--out-dir=PATH]
//
// Cold start previously parsed/compiled ~90 unbundled ESM modules serially
// through the asar/filesystem layer. The bundled dist/main.mjs collapses the
// main-process import graph into one file; dist/preload.cjs does the same for
// the sandboxed preload. Worker entry points, runtime-read data files and the
// self-spawning plugin-source worker stay standalone files next to the bundle
// (package.mjs stages the raw src tree for them), so every
// `new URL(..., import.meta.url)` reference keeps its original meaning.
import { mkdir, copyFile } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const desktop = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const selected = process.argv.slice(2).filter(arg => arg.startsWith('--out-dir='))
if (selected.length > 1 || selected[0] === '--out-dir=') throw new Error('Choose one nonempty --out-dir=PATH')
const output = selected.length ? path.resolve(selected[0].slice('--out-dir='.length)) : path.join(desktop, 'dist')
const src = path.join(desktop, 'src')

// plugin-source.mjs spawns itself as a worker (new Worker(new URL(import.meta.url))).
// Inlining it into the main bundle would execute the entire host inside that
// worker, so it stays an external standalone module beside the bundle.
const standaloneModules = ['plugin-source.mjs']

const hostPlugin = {
  name: 'futureox-host-standalone',
  setup(build) {
    build.onResolve({ filter: /^\.\/plugin-source\.mjs$/ }, args => ({ path: args.path, external: true }))
  },
}

await mkdir(output, { recursive: true })
const [main, preload] = await Promise.all([
  Bun.build({
    entrypoints: [path.join(src, 'main.mjs')],
    outdir: output,
    naming: '[name].mjs',
    target: 'node',
    format: 'esm',
    // Keep identifiers for debuggable packaged stacks; drop whitespace and
    // redundant syntax only.
    minify: { whitespace: true, identifiers: false, syntax: true },
    external: ['electron'],
    plugins: [hostPlugin],
  }),
  Bun.build({
    entrypoints: [path.join(src, 'preload.cjs')],
    outdir: output,
    naming: '[name].cjs',
    target: 'node',
    format: 'cjs',
    minify: { whitespace: true, identifiers: false, syntax: true },
    external: ['electron'],
  }),
])
if (!main.success) {
  for (const log of main.logs) console.error(String(log))
  throw new Error('Host main bundle failed')
}
if (!preload.success) {
  for (const log of preload.logs) console.error(String(log))
  throw new Error('Host preload bundle failed')
}
// The external standalone module must exist beside the bundle for direct
// dist runs; packaged staging already carries the raw src copy.
for (const name of standaloneModules) {
  await copyFile(path.join(src, name), path.join(output, name))
}
const emitted = [...main.outputs, ...preload.outputs].map(file => path.relative(output, file.path))
if (emitted.some(name => name.includes('/') || !/^(?:main\.mjs|preload\.cjs)$/.test(name))) {
  throw new Error(`Unexpected host bundle output layout: ${emitted.join(', ')}`)
}
console.log(`Bundled host startup artifacts -> ${output} (${emitted.join(', ')})`)
