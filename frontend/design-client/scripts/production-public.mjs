import { constants } from 'node:fs'
import { copyFile, mkdir, readdir, readFile, realpath, stat } from 'node:fs/promises'
import { createHash } from 'node:crypto'
import path from 'node:path'

const sha = bytes => createHash('sha256').update(bytes).digest('hex')

// This identifies the public build input, not bytes authenticated at runtime.
// Generated output is an optional consistency check, never a fallback source.
export async function publicWasmInputHash(publicDirectory, generatedDirectory, dependencies = {}) {
  const read = dependencies.read ?? readFile, list = dependencies.list ?? readdir
  const name = 'design_kernel_bg.wasm'
  const runtimeHash = sha(await read(path.join(publicDirectory, 'kernel', name)))
  if (generatedDirectory) {
    let files
    try { files = (await list(generatedDirectory)).filter(value => value.endsWith('.wasm')).sort() }
    catch (error) {
      if (error?.code !== 'ENOENT') throw error
      files = [] // Portable archives may include bindings/public WASM only.
    }
    if (files.length > 1 || (files.length === 1 && files[0] !== name))
      throw new Error('Ambiguous generated WASM input')
    if (files.length === 1 && sha(await read(path.join(generatedDirectory, name))) !== runtimeHash)
      throw new Error('Generated and public WASM inputs differ')
  }
  return runtimeHash
}

export async function assertPublicWasmHash(directory, expected, generatedDirectory) {
  if (!/^[0-9a-f]{64}$/.test(expected)) throw new Error('Invalid expected public WASM hash')
  if (await publicWasmInputHash(directory, generatedDirectory) !== expected)
    throw new Error('Public WASM changed during production build')
}

// Reference fixtures remain available to development/test tooling, but must not
// silently become distributed product assets through Vite's public-directory copy.
const EXCLUDED_PUBLIC_ENTRIES = new Set([
  'fidelity',
  'figma-blur-verify.html',
  'canvas-chrome-verify.html',
  'sdf-shadow-verify.html',
])
const COPY_CONCURRENCY = 32

function unsupportedPublicAsset(source) {
  throw new Error(`Unsupported production public asset type: ${source}`)
}

// Resolve the tree first, then copy regular files concurrently. Recursive cp
// walks entries serially and is many times slower over font-sized trees; the
// explicit copy preserves dereference semantics for worktree symlinks.
async function collectPublicEntry(state, source, destination, entry, ancestors) {
  let directory = entry.isDirectory()
  if (entry.isSymbolicLink()) {
    const info = await stat(source)
    if (info.isDirectory()) directory = true
    else if (info.isFile()) {
      state.files.push([source, destination])
      return
    } else unsupportedPublicAsset(source)
  } else if (!directory) {
    if (!entry.isFile()) unsupportedPublicAsset(source)
    state.files.push([source, destination])
    return
  }
  const real = await realpath(source)
  if (ancestors.has(real)) throw new Error(`Symbolic link cycle in production public assets: ${source}`)
  const nested = new Set(ancestors)
  nested.add(real)
  state.directories.push(destination)
  const entries = await readdir(source, { withFileTypes: true })
  await Promise.all(entries.map(child => collectPublicEntry(
    state, path.join(source, child.name), path.join(destination, child.name), child, nested,
  )))
}

async function copyRegularFiles(files) {
  let next = 0
  async function worker() {
    while (next < files.length) {
      const [source, destination] = files[next++]
      // CoW-clone large fonts/core assets when the filesystem supports it,
      // falling back to an ordinary copy otherwise.
      await copyFile(source, destination, constants.COPYFILE_FICLONE)
    }
  }
  await Promise.all(Array.from({ length: Math.min(COPY_CONCURRENCY, files.length) }, worker))
}

export async function copyProductionPublic(source, destination, wasmIdentity = {}) {
  const from = path.resolve(source), to = path.resolve(destination)
  if (to === from || to.startsWith(from + path.sep) || from.startsWith(to + path.sep))
    throw new Error('Production output and public sources must be separate directories')
  const { expectedWasmSha256, generatedDirectory } = wasmIdentity
  const verified = expectedWasmSha256 !== undefined
  if (verified) await assertPublicWasmHash(from, expectedWasmSha256, generatedDirectory)
  await mkdir(to, { recursive: true })
  const entries = (await readdir(from, { withFileTypes: true })).filter(
    entry => !EXCLUDED_PUBLIC_ENTRIES.has(entry.name),
  )
  const state = { directories: [], files: [] }
  const rootAncestors = new Set([await realpath(from)])
  await Promise.all(entries.map(entry => collectPublicEntry(
    state, path.join(from, entry.name), path.join(to, entry.name), entry, rootAncestors,
  )))
  await Promise.all(state.directories.map(directory => mkdir(directory, { recursive: true })))
  await copyRegularFiles(state.files)
  if (verified) {
    await assertPublicWasmHash(from, expectedWasmSha256, generatedDirectory)
    await assertPublicWasmHash(to, expectedWasmSha256)
  }
}

export async function resolveDevKernelWasm(publicDir, rootDir) {
  if (publicDir) {
    const publicWasm = path.resolve(publicDir, 'kernel/design_kernel_bg.wasm')
    const publicInfo = await stat(publicWasm).catch(() => null)
    if (publicInfo?.isFile() && publicInfo.size > 0) return null
  }
  const generatedWasm = path.resolve(rootDir, 'src/generated/design-kernel/design_kernel_bg.wasm')
  const generatedInfo = await stat(generatedWasm).catch(() => null)
  if (!generatedInfo?.isFile() || generatedInfo.size <= 0) return null
  return readFile(generatedWasm)
}

export function devKernelWasmFallback() {
  let config
  return {
    name: 'futureox-dev-kernel-wasm-fallback',
    apply: 'serve',
    configResolved(value) { config = value },
    configureServer(server) {
      server.middlewares.use(async (req, res, next) => {
        if ((req.method !== 'GET' && req.method !== 'HEAD') || !req.url) return next()
        const pathname = req.url.split('?', 1)[0]
        if (pathname !== '/kernel/design_kernel_bg.wasm') return next()
        try {
          const bytes = await resolveDevKernelWasm(config?.publicDir, config?.root ?? process.cwd())
          if (!bytes) return next()
          res.statusCode = 200
          res.setHeader('Content-Type', 'application/wasm')
          res.setHeader('Content-Length', String(bytes.byteLength))
          res.setHeader('Cache-Control', 'no-store')
          res.end(req.method === 'HEAD' ? undefined : bytes)
        } catch (error) {
          next(error)
        }
      })
    },
  }
}

export function productionPublicAssets({ expectedWasmSha256, requireWasm = false } = {}) {
  let config
  return {
    name: 'futureox-production-public-assets',
    apply: 'build',
    config: () => ({ build: { copyPublicDir: false } }),
    configResolved(value) { config = value },
    async writeBundle() {
      if (requireWasm && expectedWasmSha256 === undefined) {
        throw new Error('Missing or unverified public kernel WASM (public/kernel/design_kernel_bg.wasm); run "bun run build:kernel" first')
      }
      if (config.publicDir) await copyProductionPublic(config.publicDir, path.resolve(config.root, config.build.outDir), {
        expectedWasmSha256,
        generatedDirectory: path.resolve(config.root, 'src/generated/design-kernel'),
      })
    },
  }
}
