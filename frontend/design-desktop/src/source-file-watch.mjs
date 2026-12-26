import { watch } from 'node:fs'
import path from 'node:path'

// Windows editors commonly replace a document by renaming a temporary file.
// Watch the stable directory entry and only re-poll the already granted path.
// A missing filename is an ambiguous change, never a new path to open.
export function watchSourceFile(filePath, notify, platform = process.platform, observe = watch) {
  const options = { persistent: false }
  if (platform !== 'win32') return observe(filePath, options, notify)
  const name = path.win32.basename(filePath).toLowerCase()
  return observe(path.win32.dirname(filePath), options, (_event, entry) => {
    if (entry == null || String(entry).toLowerCase() === name) notify()
  })
}
