import { open, unlink } from 'node:fs/promises'
import { randomUUID } from 'node:crypto'
import { renameWithRetry } from './atomic-replace.mjs'

const valid = value => value === 'system' || value === 'light' || value === 'dark'

export async function readInterfaceAppearance(filename) {
  let file
  try {
    file = await open(filename, 'r')
    const stat = await file.stat()
    if (!stat.isFile() || stat.size > 256) return null
    const buffer = Buffer.alloc(257)
    const { bytesRead } = await file.read(buffer, 0, buffer.length, 0)
    if (bytesRead > 256) return null
    const value = JSON.parse(buffer.subarray(0, bytesRead).toString('utf8'))
    return value?.version === 1 && valid(value.appearance) ? value.appearance : null
  } catch {
    return null
  } finally {
    await file?.close()
  }
}

export async function writeInterfaceAppearance(filename, appearance) {
  if (!valid(appearance)) throw new TypeError('Unsupported interface appearance')
  const temporary = `${filename}.${randomUUID()}.tmp`
  let file, created = false
  try {
    file = await open(temporary, 'wx', 0o600)
    created = true
    await file.writeFile(JSON.stringify({ version: 1, appearance }))
    await file.sync()
    await file.close()
    file = undefined
    await renameWithRetry(temporary, filename)
  } finally {
    await file?.close()
    if (created) await unlink(temporary).catch(error => { if (error.code !== 'ENOENT') throw error })
  }
}
