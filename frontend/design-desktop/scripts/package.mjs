import { stageMcp } from './mcp-bundle.mjs'
import { packager } from '@electron/packager'
import { cp, mkdir, rm, readFile, writeFile } from 'node:fs/promises'
import { createReadStream, existsSync, readdirSync, statSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'
import path from 'node:path'
import { assertCleanRendererStaging, packageRendererFilter, packageSourceFilter } from './package-source.mjs'
import { hashReadonlyFile, stageElectronNotices, writeUnsignedResourceList } from './release-package-resources.mjs'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const require = createRequire(import.meta.url)
const exact = process.argv.includes('--exact')
const preview = process.argv.includes('--preview')
const buildTag = process.argv.find(value => value.startsWith('--build-tag='))?.slice('--build-tag='.length)
if (buildTag !== undefined && !/^[a-z0-9][a-z0-9-]{0,63}$/.test(buildTag)) throw new Error('Invalid build tag')
const local = process.argv.includes('--local')
if ([exact, preview, local].filter(Boolean).length > 1) throw new Error('Select only one package variant')
const packageName = exact ? 'futureox-desgin Exact' : preview ? 'futureox-desgin Preview' : 'futureox-desgin'
const bundleId = local ? 'com.futureox.desgin.local' : exact ? 'com.futureox.desgin.exact' : preview ? 'com.futureox.desgin.preview' : 'com.futureox.desgin'
const staging = path.join(root, 'dist/package-app')
await rm(staging, { recursive: true, force: true })
await mkdir(staging, { recursive: true })
await cp(path.join(root, 'assets'), path.join(staging, 'assets'), { recursive: true })
await cp(path.join(root, 'src'), path.join(staging, 'src'), { recursive: true, filter: packageSourceFilter(path.join(root, 'src')) })
if (existsSync(path.join(root, 'dist/renderer/fidelity'))) throw new Error('Reference fixtures found in renderer output; rebuild before packaging')
for (const name of ['figma-blur-verify.html', 'canvas-chrome-verify.html', 'sdf-shadow-verify.html']) {
  if (existsSync(path.join(root, 'dist/renderer', name))) throw new Error(`Verification page ${name} found in renderer output; rebuild before packaging`)
}
const hasBuildManifest = existsSync(path.join(root, 'dist/build-manifest.json'))
await cp(path.join(root, 'dist/renderer'), path.join(staging, 'renderer'), {
  recursive: true,
  filter: packageRendererFilter(path.join(root, 'dist/renderer')),
})
assertCleanRendererStaging(staging, { requireIndexHtml: hasBuildManifest })
const metadata = JSON.parse(await readFile(path.join(root, 'package.json'), 'utf8'))
const electronArchive = `electron-v${metadata.devDependencies.electron}-${process.platform}-${process.arch}.zip`
async function readExpectedElectronSha(strict) {
  try {
    const checksums = JSON.parse(await readFile(path.join(path.dirname(require.resolve('electron')), 'checksums.json'), 'utf8'))
    return checksums[electronArchive]
  } catch (error) {
    if (strict) throw error
    return undefined
  }
}
async function fileSha256(targetPath) {
  const hash = createHash('sha256')
  for await (const chunk of createReadStream(targetPath)) hash.update(chunk)
  return hash.digest('hex')
}
let electronZipDir = process.env.ELECTRON_ZIP_DIR
if (electronZipDir) {
  const expectedElectronSha = await readExpectedElectronSha(true)
  if (typeof expectedElectronSha !== 'string') throw new Error(`Electron checksum is unavailable for ${electronArchive}`)
  if ((await fileSha256(path.join(electronZipDir, electronArchive))) !== expectedElectronSha) {
    throw new Error(`Electron ZIP checksum mismatch: ${electronArchive}`)
  }
} else {
  const expectedElectronSha = await readExpectedElectronSha(false)
  if (typeof expectedElectronSha === 'string') {
    const cacheRoots = [
      process.env.ELECTRON_CACHE,
      process.env.electron_config_cache,
      path.join(process.env.HOME ?? '', '.cache/electron'),
      path.join(process.env.HOME ?? '', 'Library/Caches/electron'),
      path.join(process.env.LOCALAPPDATA ?? '', 'electron/Cache'),
    ].filter(Boolean)
    for (const cacheRoot of cacheRoots) {
      if (!existsSync(cacheRoot)) continue
      const queue = [{ dir: cacheRoot, depth: 0 }]
      while (queue.length && !electronZipDir) {
        const { dir, depth } = queue.pop()
        let entries = []
        try { entries = readdirSync(dir, { withFileTypes: true }) } catch { continue }
        for (const entry of entries) {
          const full = path.join(dir, entry.name)
          if (entry.isFile() && entry.name === electronArchive && statSync(full).size > 0) {
            if ((await fileSha256(full)) === expectedElectronSha) {
              electronZipDir = dir
              break
            }
          } else if (entry.isDirectory() && depth < 2) {
            queue.push({ dir: full, depth: depth + 1 })
          }
        }
      }
      if (electronZipDir) break
    }
  }
}
await writeFile(
  path.join(staging, 'package.json'),
  JSON.stringify(
    {
      name: 'futureox-desgin',
      productName: packageName,
      version: metadata.version,
      description: metadata.description,
      main: 'src/main.mjs',
      type: 'module',
      private: true,
    },
    null,
    2,
  ),
)
// Package only for this machine: the bundled Rust executable must match the OS/CPU.
// Code signing, notarization and installers are separate release work on each target OS.
const mcp = path.join(root, 'dist/design-mcp')
await stageMcp(path.resolve(root, '../..'), mcp)
// The list rides inside app.asar. formalRelease stays false: this packager
// does not sign, notarize, or launch an installer.
const resourceList = writeUnsignedResourceList({ staging, desktop: root })
if (resourceList.formalRelease !== false || resourceList.signature !== 'not_run') {
  throw new Error('Unsigned packager cannot write a formal release resource list')
}
// Ship the project MIT text alongside first-party binaries, host source and icons.
const repoLicensePath = path.resolve(root, '../..', 'LICENSE')
const projectLicense = path.join(root, 'dist/project-license')
await rm(projectLicense, { recursive: true, force: true })
await mkdir(projectLicense, { recursive: true })
await cp(repoLicensePath, path.join(projectLicense, 'LICENSE'))
if (hashReadonlyFile(path.join(projectLicense, 'LICENSE')).sha256 !== hashReadonlyFile(repoLicensePath).sha256) {
  throw new Error('Staged project LICENSE does not match repository LICENSE')
}
if (hasBuildManifest) {
  const { assertCurrentDesktopBuild } = await import('./build-inputs.mjs')
  await assertCurrentDesktopBuild(root)
  if (!existsSync(path.join(root, 'third-party-notices/cargo'))) {
    throw new Error('Missing cargo third-party-notices directory for desktop packaging')
  }
  for (const fontAsset of ['NotoSansSC.ttf', 'OFL.txt', 'source.json']) {
    if (!existsSync(path.join(root, 'dist/fonts', fontAsset))) {
      throw new Error(`Missing staged font asset ${fontAsset}; run build.mjs before packaging`)
    }
  }
}
const outDir = path.join(root, 'release', ...(local ? ['local'] : exact ? ['exact'] : preview ? ['preview'] : []), ...(buildTag ? [buildTag] : []))
await rm(path.join(outDir, `${packageName}-${process.platform}-${process.arch}`), { recursive: true, force: true })
const outputs = await packager({
  dir: staging,
  name: packageName,
  appBundleId: bundleId,
  icon: path.join(root, 'assets/branding', `futureox-desgin.${process.platform === 'darwin' ? 'icns' : process.platform === 'win32' ? 'ico' : 'png'}`),
  extendInfo: {
    NSHighResolutionCapable: true,
    CFBundleDocumentTypes: [{ CFBundleTypeName: 'futureox-desgin Document', CFBundleTypeRole: 'Editor',
      LSHandlerRank: 'Alternate', LSItemContentTypes: ['com.futureox.desgin.document'], CFBundleTypeExtensions: ['fd'] }],
    UTExportedTypeDeclarations: [{ UTTypeIdentifier: 'com.futureox.desgin.document', UTTypeDescription: 'futureox-desgin Document',
      UTTypeConformsTo: ['public.data', 'public.content'], UTTypeTagSpecification: { 'public.filename-extension': ['fd'], 'public.mime-type': ['application/vnd.futureox-desgin'] } }],
  },
  executableName: 'futureox-desgin',
  platform: process.platform,
  arch: process.arch,
  electronVersion: metadata.devDependencies.electron,
  download: { cacheRoot: process.env.ELECTRON_CACHE || process.env.electron_config_cache },
  electronZipDir,
  afterExtract: [({ buildPath, platform, electronVersion }) => {
    stageElectronNotices(buildPath, platform, electronVersion ?? metadata.devDependencies.electron)
  }],
  appVersion: metadata.version,
  out: outDir,
  overwrite: true,
  asar: true,
  prune: false,
  extraResource: [mcp, path.join(root, 'dist/sidecar'), path.join(root, 'dist/bin'), path.join(root, 'dist/fonts'), path.join(root, 'third-party-notices'), projectLicense],
})
for (const output of outputs) console.log(`Unsigned native development bundle: ${output}`)
