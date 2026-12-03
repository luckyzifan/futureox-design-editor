import assert from 'node:assert/strict'
import { readFileSync, readdirSync } from 'node:fs'
import { join, relative } from 'node:path'
import { fileURLToPath } from 'node:url'
import { strFromU8 } from 'fflate'

export const sketchFixtures = fileURLToPath(new URL('../../../testing/fixtures/', import.meta.url))
export const officialReference = join(sketchFixtures, 'sketch-official/reference-files/files')

export function* officialSketchDirectories() {
  const directories = path => readdirSync(path, { withFileTypes: true })
    .filter(entry => entry.isDirectory()).map(entry => entry.name).sort()
  for (const version of directories(officialReference)) {
    for (const feature of directories(join(officialReference, version))) {
      yield { version, feature, directory: join(officialReference, version, feature) }
    }
  }
}

export function archiveEntries(directory) {
  const files = {}
  for (const entry of readdirSync(directory, { recursive: true, withFileTypes: true })) {
    if (!entry.isFile()) continue
    const absolute = join(entry.parentPath, entry.name)
    files[relative(directory, absolute)] = readFileSync(absolute)
  }
  return files
}

export function sketchPages(files, name = 'Sketch archive') {
  assert.ok(files['document.json'], name + ': missing document.json')
  const document = JSON.parse(strFromU8(files['document.json']))
  assert.ok(Array.isArray(document.pages), name + ': missing page references')
  return document.pages.map(({ _ref }) => {
    const path = _ref + '.json'
    assert.ok(files[path], name + ': missing referenced page ' + path)
    return JSON.parse(strFromU8(files[path]))
  })
}
