// Packaged-application drivers that assert one operating system's bundle layout
// refuse to run elsewhere instead of failing halfway with a path error. Exit
// code 0 with an explicit SKIPPED line means "not run on this host"; it never
// means the checks passed.
import path from 'node:path'
import { fileURLToPath } from 'node:url'

export function skipUnsupportedPlatform({ script, supported, reason }) {
  const platform = `${process.platform}/${process.arch}`
  if (supported.includes(process.platform)) return
  const name = path.basename(script)
  console.log(`SKIPPED (NOT RUN) ${name}: this driver supports ${supported.join(', ')} and was asked to run on ${platform}.`)
  console.log(`REASON: ${reason}`)
  process.exit(0)
}

export function requirePlatform(metaUrl, supported, reason) {
  skipUnsupportedPlatform({ script: fileURLToPath(metaUrl), supported, reason })
}