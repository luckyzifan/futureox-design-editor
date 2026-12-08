// Capture build provenance without claiming byte-reproducibility. Generated bindings,
// WASM and renderer output are artifact hashes, not compiler source inputs.
import { createHash } from 'node:crypto'
import { lstat, mkdir, readdir, readFile } from 'node:fs/promises'
import path from 'node:path'
import { isDeepStrictEqual } from 'node:util'
import { RENDERER_DOCUMENTS } from './package-source.mjs'
import { expectedNativeInstallPaths } from './release-package-resources.mjs'

export const BUILD_DIRECTORIES = [
  'frontend/design-desktop/src',
  'frontend/design-mcp/src',
  'frontend/design-desktop/assets',
  'frontend/design-desktop/scripts',
  'frontend/design-client/src',
  'frontend/design-client/public',
  'design-studio/crates/design-kernel/src',
  'design-studio/crates/splash-glyph/src',
  'design-studio/crates/design-desktop-backend/src',
  'design-studio/crates/design-gpu/src',
  'design-studio/crates/design-agent/src',
  'design-studio/crates/design-kernel/shaders',
  'vendor/moxcms/src',
  'vendor/flo_curves/src',
  'vendor/ttf-parser/src',
]
export const BUILD_FILES = [
  'frontend/design-client/bun.lock',
  'frontend/design-desktop/bun.lock',
  'frontend/design-client/package.json',
  'frontend/design-client/vite.config.ts',
  'frontend/design-client/scripts/production-public.mjs',
  'THIRD_PARTY_NOTICES.md',
  'frontend/design-client/tsconfig.json',
  ...RENDERER_DOCUMENTS.map(file => 'frontend/design-client/' + file),
  'frontend/design-desktop/package.json',
  'docs/ELECTRON_LOCAL_MCP.zh-CN.md',
  'design-studio/Cargo.toml',
  'design-studio/Cargo.lock',
  'design-studio/crates/design-kernel/Cargo.toml',
  'design-studio/crates/design-kernel/build.rs',
  'design-studio/crates/design-kernel/native/sketch_font_outline.swift',
  'design-studio/crates/splash-glyph/Cargo.toml',
  'design-studio/crates/design-desktop-backend/Cargo.toml',
  'design-studio/crates/design-gpu/Cargo.toml',
  'design-studio/crates/design-agent/Cargo.toml',
  'design-studio/scripts/build-web.py',
  'rust-toolchain.toml',
  '.cargo/config.toml',
  'vendor/moxcms/Cargo.toml',
  'vendor/flo_curves/Cargo.toml',
  'vendor/flo_curves/LICENSE',
  'vendor/flo_curves/PATCHES.md',
  'vendor/ttf-parser/Cargo.toml',
  'vendor/ttf-parser/LICENSE-APACHE',
  'vendor/ttf-parser/LICENSE-MIT',
  'vendor/ttf-parser/PATCHES.md',
  'frontend/design-desktop/vendor/ffmpeg/README.md',
  'frontend/design-desktop/vendor/ffmpeg/linux-x64/ffmpeg',
  'frontend/design-desktop/vendor/ffmpeg/linux-x64/LICENSE.txt',
  'frontend/design-desktop/vendor/ffmpeg/linux-x64/BUILD.txt',
  'frontend/design-desktop/vendor/ffmpeg/linux-x64/rebuild.sh',
  'frontend/design-desktop/vendor/ffmpeg/linux-x64/COPYING.GPLv2',
  'frontend/design-desktop/vendor/ffmpeg/linux-x64/COPYING.GPLv3',
  'frontend/design-desktop/vendor/ffmpeg/linux-x64/COPYING.LGPLv2.1',
  'frontend/design-desktop/vendor/ffmpeg/linux-x64/COPYING.LGPLv3',
  'frontend/design-desktop/vendor/ffmpeg/linux-x64/x264-COPYING',
  'frontend/design-desktop/vendor/ffmpeg/linux-x64/libvpx-LICENSE',
  'frontend/design-desktop/vendor/ffmpeg/linux-x64/source.json',
  'frontend/design-desktop/vendor/ffmpeg/linux-x64/sources/ffmpeg-n7.0.2.tar.gz',
  'frontend/design-desktop/vendor/ffmpeg/linux-x64/sources/libvpx-1.15.2.tar.gz',
  'frontend/design-desktop/vendor/ffmpeg/linux-x64/sources/x264-b35605ace3ddf7c1a5d67a2eb553f034aef41d55.tar.gz',
  'frontend/design-desktop/vendor/ffmpeg/darwin-arm64/README.md',
  'frontend/design-desktop/vendor/ffmpeg/darwin-x64/README.md',
  'frontend/design-desktop/vendor/ffmpeg/win32-x64/README.md',
  'frontend/design-desktop/vendor/ffmpeg/win32-x64/source.json',
]

export function buildProfile(args) {
  const chosen = ['--debug', '--fast', '--release'].filter((flag) => args.includes(flag))
  if (chosen.length > 1) throw Error(`Choose one of --debug, --fast or --release (got ${chosen.join(' + ')})`)
  if (chosen[0] === '--debug') return 'debug'
  if (chosen[0] === '--fast') return 'desktop-dev'
  return 'release'
}

/** Explicit isolated build output must be fresh: Vite empties renderer/. */
export async function buildOutput(desktop, args) {
  const selected = args.filter(arg => arg.startsWith('--out-dir='))
  if (selected.length > 1 || selected[0] === '--out-dir=') throw Error('Choose one nonempty --out-dir=PATH')
  if (!selected.length) return path.join(desktop, 'dist')
  const output = path.resolve(selected[0].slice('--out-dir='.length))
  await mkdir(output) // Existing directories, including symlinks, reject.
  return output
}

export async function buildInputs(core) {
  const orderedNames = []
  async function visit(relative) {
    if (
      relative === 'frontend/design-client/src/generated' ||
      relative === 'frontend/design-client/public/kernel'
    )
      return
    const entries = await readdir(path.join(core, relative), { withFileTypes: true })
    for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
      const name = `${relative}/${entry.name}`
      if (entry.isDirectory()) await visit(name)
      else if (entry.isFile()) orderedNames.push(name)
      else throw new Error(`Unexpected build input: ${name}`)
    }
  }
  for (const directory of BUILD_DIRECTORIES) await visit(directory)
  for (const name of BUILD_FILES) orderedNames.push(name)
  const uniqueNames = [...new Set(orderedNames)]
  const hashes = new Map()
  const concurrency = 32
  for (let i = 0; i < uniqueNames.length; i += concurrency) {
    const batch = uniqueNames.slice(i, i + concurrency)
    const computed = await Promise.all(batch.map(async (name) => [
      name,
      createHash('sha256').update(await readFile(path.join(core, name))).digest('hex'),
    ]))
    for (const [name, digest] of computed) hashes.set(name, digest)
  }
  const result = {}
  for (const name of orderedNames) result[name] = hashes.get(name)
  return result
}

// Read-only preflight for a local desktop build. This checks its compiler
// inputs and mandatory runtime files. Package signature/byte verification is
// a separate step; optional FFmpeg can be absent on an unvendored host.
export function desktopRuntimeFiles(platform = process.platform) {
  return [
    ...RENDERER_DOCUMENTS.map(file => 'renderer/' + file),
    'renderer/kernel/design_kernel_bg.wasm',
    'renderer/fonts/NotoSansSC.ttf',
    'fonts/NotoSansSC.ttf',
    'fonts/OFL.txt',
    'fonts/source.json',
    ...expectedNativeInstallPaths(platform).filter(p => !p.startsWith('bin/ffmpeg')),
  ]
}

export async function assertCurrentDesktopBuild(
  desktop,
  { core = path.resolve(desktop, '../..'), output = path.join(desktop, 'dist'), expectedProfile } = {},
) {
  const reject = reason => { throw new Error(`${reason} in ${output}. Rebuild the desktop app first.`) }
  const directories = new Set()
  async function check(relative) {
    let directory = output
    for (const part of ['', ...relative.split('/').slice(0, -1)]) {
      directory = path.join(directory, part)
      if (directories.has(directory)) continue
      const info = await lstat(directory).catch(error => {
        if (error.code === 'ENOENT') reject(`Missing desktop ${relative}`)
        throw error
      })
      if (!info.isDirectory()) reject(`Expected a regular directory for ${relative}`)
      directories.add(directory)
    }
    const info = await lstat(path.join(output, relative)).catch(error => {
      if (error.code === 'ENOENT') reject(`Missing desktop ${relative}`)
      throw error
    })
    if (!info.isFile() || !info.size) reject(`Expected a non-empty regular file for ${relative}`)
  }
  await check('build-manifest.json')
  const manifest = JSON.parse(await readFile(path.join(output, 'build-manifest.json'), 'utf8'))
  if (manifest?.format !== 1) reject('Unsupported desktop build manifest')
  if (manifest.platform !== process.platform || manifest.arch !== process.arch)
    reject('Desktop build platform or architecture mismatch')
  if (!['debug', 'desktop-dev', 'release'].includes(manifest.profile) ||
      (expectedProfile !== undefined && manifest.profile !== expectedProfile)) reject('Desktop build profile mismatch')
  for (const file of desktopRuntimeFiles()) await check(file)
  if (!isDeepStrictEqual(manifest.sources, await buildInputs(core))) reject('Desktop build is stale relative to source')
  return manifest
}
