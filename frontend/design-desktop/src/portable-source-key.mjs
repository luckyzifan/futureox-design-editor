import { createHmac, randomBytes } from 'node:crypto'

// Per-launch opaque identity for a portable source path. Only equality matters
// to the renderer; the native path itself never leaves the host.
const secret = randomBytes(32)

export function portableSourceKey(filePath) {
  if (typeof filePath !== 'string' || !filePath) return undefined
  return createHmac('sha256', secret).update(filePath).digest('hex').slice(0, 32)
}
