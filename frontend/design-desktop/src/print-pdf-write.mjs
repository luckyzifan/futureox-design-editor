import { randomBytes } from 'node:crypto'
import { constants } from 'node:fs'
import { open, rm } from 'node:fs/promises'
import path from 'node:path'
import { renameWithRetry } from './atomic-replace.mjs'

/** Publish a print PDF atomically: stage bytes in an exclusively created temp
 * file in the target directory, fsync it, then rename over the destination.
 * Any failure removes the staging file and leaves an existing target intact. */
export async function writePrintPdfAtomic(targetPath, bytes, writeFile, {
  openFile = open,
  renameFile = (from, to) => renameWithRetry(from, to),
  removeFile = rm,
} = {}) {
  const directory = path.dirname(targetPath)
  const temporary = path.join(directory, `.${path.basename(targetPath)}.${process.pid}.${randomBytes(12).toString('hex')}.tmp`)
  let handle = null
  try {
    await writeFile(temporary, bytes, { flag: 'wx' })
    handle = await openFile(temporary, constants.O_RDWR | (constants.O_NOFOLLOW || 0))
    await handle.sync()
    await handle.close()
    handle = null
    await renameFile(temporary, targetPath)
  } catch (error) {
    if (handle) await handle.close().catch(() => {})
    await removeFile(temporary, { force: true }).catch(() => {})
    throw error
  }
}
