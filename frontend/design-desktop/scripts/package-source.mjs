import { existsSync, lstatSync, readdirSync } from 'node:fs'
import path from 'node:path'
import { APP_MIME_TYPES, STREAM_THRESHOLD_BYTES } from '../src/renderer-resources.mjs'
import { isExtensionFontPath } from '../src/offline-font-pack.mjs'

// These paths belong to the removed sprite backend. Keep the current host and
// companion policy, plus all unrelated resources, even in a reused working tree.
const retired = [path.join('pet', 'renderer'), path.join('pet', 'controller.mjs'), path.join('pet', 'preload.cjs')]
const retiredPosix = ['pet/renderer', 'pet/controller.mjs', 'pet/preload.cjs']

// Production documents under renderer/. Match the full relative path
// and case consistently during staging, preflight and ASAR inventory.
export const RENDERER_DOCUMENTS = Object.freeze(['index.html', 'prototype.html', 'assistant.html'])

export const WITHHELD_RENDERER_HTML = Object.freeze([
  'figma-blur-verify.html',
  'canvas-chrome-verify.html',
  'sdf-shadow-verify.html',
])

function toPosix(value) {
  return value.split(path.sep).join('/').replace(/^(?:\.\/|\/)+/, '')
}

export function isExcludedRendererPath(relativePath) {
  const normalized = toPosix(String(relativePath ?? ''))
  if (!normalized || normalized === '.') return false
  const segments = normalized.split('/')
  if (segments.some(segment => segment.toLowerCase() === 'fidelity')) return true
  const base = segments.at(-1) ?? ''
  if (WITHHELD_RENDERER_HTML.includes(base.toLowerCase())) return true
  if (/^licenses(?:\/|$)/i.test(normalized)) return false
  if (/\.html?$/i.test(base) && !RENDERER_DOCUMENTS.includes(normalized)) return true
  return false
}

export function packageSourceFilter(sourceRoot) {
  const root = path.resolve(sourceRoot)
  return source => {
    const relative = path.relative(root, source)
    if (!relative) return true
    if (/\.(?:test|spec)\.[cm]?js$|\.d\.[cm]?ts$/.test(relative)) return false
    return !retired.some(entry => relative === entry || relative.startsWith(entry + path.sep))
  }
}

export function packageRendererFilter(rendererRoot, { externalizeNotoSansSc = false, externalizeExtensionFonts = false } = {}) {
  const root = path.resolve(rendererRoot)
  return source => {
    const relative = path.relative(root, source)
    if (!relative) return true
    const posixRel = toPosix(relative)
    if (externalizeNotoSansSc && posixRel === 'fonts/NotoSansSC.ttf') return false
    if (externalizeExtensionFonts && isExtensionFontPath(posixRel)) return false
    return !isExcludedRendererPath(relative)
  }
}

function walkRegularRelative(directory, prefix = '') {
  if (!existsSync(directory)) return []
  const result = []
  for (const entry of readdirSync(directory, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
    const relative = prefix ? `${prefix}/${entry.name}` : entry.name
    const full = path.join(directory, entry.name)
    if (entry.isSymbolicLink()) throw new Error(`Refusing symbolic link in staged app input: ${relative}`)
    if (entry.isDirectory()) result.push(...walkRegularRelative(full, relative))
    else if (entry.isFile()) result.push(relative)
    else throw new Error(`Unexpected non-regular staged app input: ${relative}`)
  }
  return result
}

// fs.createReadStream opens a real file descriptor. For a packed ASAR member
// Electron extracts a temporary copy on every launch. Store only streamable
// renderer files alongside the archive, keeping their virtual paths and hashes.
export function rendererAsarOptions(appRoot) {
  const root = path.join(appRoot, 'renderer')
  const paths = walkRegularRelative(root).filter(relative =>
    Object.hasOwn(APP_MIME_TYPES, path.extname(relative)) &&
    lstatSync(path.join(root, relative)).size >= STREAM_THRESHOLD_BYTES)
  if (!paths.length) return {}
  // @electron/asar interprets unpack as a minimatch pattern against absolute
  // file names. Literal staged names must never widen the unpack pattern.
  if (paths.some(relative => !/^[A-Za-z0-9_./ -]+$/.test(relative))) {
    throw new Error('Unsupported filename for streamed renderer resource')
  }
  const members = paths.length === 1 ? paths[0] : '{' + paths.join(',') + '}'
  return { unpack: '**/renderer/' + members }
}

export function assertCleanRendererStaging(appRoot, { requireIndexHtml = true } = {}) {
  const rendererDir = path.join(appRoot, 'renderer')
  const rendererFiles = walkRegularRelative(rendererDir)
  if (requireIndexHtml || rendererFiles.length > 0) {
    const indexHtml = path.join(rendererDir, 'index.html')
    let indexInfo
    try {
      indexInfo = lstatSync(indexHtml)
    } catch {
      throw new Error('Staged desktop renderer is missing index.html')
    }
    if (!indexInfo.isFile() || indexInfo.isSymbolicLink() || indexInfo.size <= 0) {
      throw new Error('Staged desktop renderer index.html must be a non-empty regular file')
    }
  }
  const forbidden = []
  for (const relative of rendererFiles) {
    if (isExcludedRendererPath(relative)) forbidden.push(`renderer/${relative}`)
  }
  for (const relative of walkRegularRelative(path.join(appRoot, 'src'))) {
    if (retiredPosix.some(entry => relative === entry || relative.startsWith(`${entry}/`))) {
      forbidden.push(`src/${relative}`)
    }
    if (/\.html?$/i.test(relative)) forbidden.push(`src/${relative}`)
  }
  for (const relative of walkRegularRelative(path.join(appRoot, 'assets'))) {
    if (/\.html?$/i.test(relative)) forbidden.push(`assets/${relative}`)
  }
  if (forbidden.length) {
    throw new Error(`Forbidden verification or excluded files in packaged app: ${forbidden.slice(0, 8).join(', ')}`)
  }
}
