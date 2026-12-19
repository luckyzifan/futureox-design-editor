import { createHash } from 'node:crypto'
import { execFile } from 'node:child_process'
import path from 'node:path'
import { promisify } from 'node:util'
import { buildInputs } from './build-inputs.mjs'
import { publicWasmInputHash } from '../../design-client/scripts/production-public.mjs'
const exec = promisify(execFile)
const sha = value => createHash('sha256').update(value).digest('hex')
export const identityFingerprint = entries => sha(JSON.stringify(Object.entries(entries).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0)))
const sourceDigestFields = ['producerSourceSha256', 'failureDictionarySha256']
const wasmDigestField = 'producerWasmInputSha256'
const digestPattern = /^[0-9a-f]{64}$/

/** Parse only the fixed render-diagnostic identity produced by the desktop
 * build runner. Malformed or incomplete values fall back to recomputation. */
export function parseRenderDiagnosticBuildIdentity(raw) {
  if (typeof raw !== 'string' || !raw || raw.length > 2048) return undefined
  let value
  try { value = JSON.parse(raw) } catch { return undefined }
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined
  const out = { producerIdentityStatus: 0, producerCommitStatus: 0, producerBuildMode: value.producerBuildMode === 1 ? 1 : 2 }
  if (value.producerCommitStatus === 1 && typeof value.producerCommit === 'string' && /^[0-9a-f]{40}$/.test(value.producerCommit)) {
    out.producerCommit = value.producerCommit
    out.producerCommitStatus = 1
  }
  if (value.producerIdentityStatus === 1 || value.producerIdentityStatus === 2) {
    if (!sourceDigestFields.every(field => typeof value[field] === 'string' && digestPattern.test(value[field]))) return undefined
    for (const field of sourceDigestFields) out[field] = value[field]
    if (value.producerIdentityStatus === 2) {
      if (typeof value[wasmDigestField] !== 'string' || !digestPattern.test(value[wasmDigestField])) return undefined
      out[wasmDigestField] = value[wasmDigestField]
    }
    out.producerIdentityStatus = value.producerIdentityStatus
  } else if (value.producerIdentityStatus !== 0) {
    return undefined
  }
  return out
}

// Runs at Vite configuration time, never per request/frame. The existing source
// inventory excludes generated bindings; the public runtime WASM gets a separate hash.
// Missing files/git are explicit unknowns, not stale hard-coded release labels.
export async function renderDiagnosticBuildIdentity(core, command, dependencies = {}) {
  const sources = dependencies.sources ?? (() => buildInputs(core))
  const head = dependencies.head ?? (async () => (await exec('git', ['rev-parse', '--verify', 'HEAD'], { cwd: core, timeout: 2000, maxBuffer: 1024 })).stdout.trim())
  const out = { producerIdentityStatus: 0, producerCommitStatus: 0, producerBuildMode: command === 'build' ? 1 : 2 }
  // A dev server may hot-replace modules after config time. Do not stamp that
  // startup snapshot as if it identified the currently executing HMR producer.
  if (command !== 'build') return out
  // Producer failure is fatal even when optional diagnostics are unavailable.
  if (dependencies.kernelReady) await dependencies.kernelReady
  try {
    const commit = await head()
    if (/^[0-9a-f]{40}$/.test(commit)) { out.producerCommit = commit; out.producerCommitStatus = 1 }
  } catch { /* Git is optional in a source increment. */ }
  try {
    const inputs = await sources()
    if (!Object.keys(inputs).length || Object.values(inputs).some(value => !/^[0-9a-f]{64}$/.test(value))) return out
    const dictionary = inputs['frontend/design-client/src/kernel/render-failure-telemetry.ts']
    if (!dictionary) return out
    out.producerSourceSha256 = identityFingerprint(inputs)
    out.failureDictionarySha256 = dictionary
    out.producerIdentityStatus = 1 // Complete configured source inventory; no verified WASM yet.
    // The copy plugin uses the same public-input consistency check and verifies
    // its captured hash again before/after copying the distributed runtime file.
    out.producerWasmInputSha256 = await publicWasmInputHash(
      path.join(core, 'frontend/design-client/public'),
      path.join(core, 'frontend/design-client/src/generated/design-kernel'),
      dependencies,
    )
    out.producerIdentityStatus = 2 // Source inventory + exact public WASM build input.
  } catch { /* Diagnostics must not turn an otherwise valid build into failure. */ }
  return out
}
