// Build the SHA-256-authenticated offline font extension pack (`dist/offline-font-pack`)
// from `frontend/design-client/public/fonts`, allowing slimmed desktop packages
// (`FUTUREOX_SLIM_FONT_PACK=1`) to shed ~79.8 MiB from `app.asar`.
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { buildOfflineFontPackManifest, stageOfflineFontPack } from '../src/offline-font-pack.mjs'

const here = path.dirname(fileURLToPath(import.meta.url))
const desktopRoot = path.resolve(here, '..')
const repoRoot = path.resolve(desktopRoot, '../..')
const defaultFontsDir = path.join(repoRoot, 'frontend/design-client/public/fonts')
const defaultOutputDir = path.join(desktopRoot, 'dist/offline-font-pack')

const dryRun = process.argv.includes('--dry-run')
const outputArg = process.argv.find(arg => arg.startsWith('--output='))?.slice('--output='.length)
const outputDir = outputArg ? path.resolve(outputArg) : defaultOutputDir

const manifest = dryRun
  ? buildOfflineFontPackManifest(defaultFontsDir)
  : await stageOfflineFontPack({ publicFontsDir: defaultFontsDir, outputDir })

console.log(JSON.stringify({
  dryRun,
  outputDir: dryRun ? null : outputDir,
  packSha256: manifest.packSha256,
  coreFamilies: manifest.coreFamilies,
  summary: manifest.summary,
}, null, 2))
