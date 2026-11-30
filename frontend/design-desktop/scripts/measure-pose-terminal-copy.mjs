// Pose-packet delivery cost on this machine. Structured clone stands in for
// MessagePortMain, which copies an ArrayBuffer and rejects a transfer list.
// Transfer and the shared slab are the in-process paths. This does not start
// Electron, WebGPU, or a display.
import { MessageChannel } from 'node:worker_threads'
import { writeFileSync, mkdirSync } from 'node:fs'
import { performance } from 'node:perf_hooks'

const sizes = [256 * 1024, 1024 * 1024, 8 * 1024 * 1024, 10 * 1024 * 1024]
const rounds = 11

function percentile(samples, p) {
  const sorted = [...samples].sort((a, b) => a - b)
  const index = Math.min(sorted.length - 1, Math.max(0, Math.ceil(p * sorted.length) - 1))
  return sorted[index]
}
function stats(samples) {
  const body = samples.slice(1)
  return {
    samples: body.length,
    minMs: Number(Math.min(...body).toFixed(3)),
    medianMs: Number(percentile(body, 0.5).toFixed(3)),
    p95Ms: Number(percentile(body, 0.95).toFixed(3)),
  }
}
function filled(byteLength) {
  const bytes = new Uint8Array(byteLength)
  bytes[0] = 70
  bytes[1] = 71
  bytes[2] = 83
  bytes[3] = 67
  bytes[byteLength - 1] = 9
  return bytes
}
function cloneOnce(bytes) {
  const started = performance.now()
  const copy = structuredClone(bytes)
  const ms = performance.now() - started
  if (copy[0] !== 70 || copy[copy.length - 1] !== 9 || copy.byteLength !== bytes.byteLength) throw Error('clone mismatch')
  if (copy.buffer === bytes.buffer) throw Error('clone aliased the source')
  return { ms, copyBytes: copy.byteLength, sourceBytes: bytes.byteLength }
}
async function transferOnce(bytes) {
  const { port1, port2 } = new MessageChannel()
  const received = new Promise(resolve => port2.once('message', resolve))
  const started = performance.now()
  port1.postMessage(bytes, [bytes.buffer])
  const copy = await received
  const ms = performance.now() - started
  port1.close(); port2.close()
  if (bytes.byteLength !== 0) throw Error('transfer left the source attached')
  if (copy[0] !== 70 || copy[copy.length - 1] !== 9) throw Error('transfer mismatch')
  return { ms, copyBytes: copy.byteLength, sourceBytes: 0 }
}
function slabOnce(bytes) {
  const slab = new SharedArrayBuffer(bytes.byteLength)
  const started = performance.now()
  new Uint8Array(slab).set(bytes)
  const ms = performance.now() - started
  const view = new Uint8Array(slab)
  if (view[0] !== 70 || view[view.length - 1] !== 9) throw Error('slab mismatch')
  return { ms, copyBytes: 0, sharedBytes: slab.byteLength, sourceBytes: bytes.byteLength }
}
function summarize(kind, samples) {
  return { kind, ...stats(samples.map(sample => sample.ms)), payloadBytes: samples[0].sourceBytes || samples[0].sharedBytes || samples[0].copyBytes }
}

const report = []
for (const byteLength of sizes) {
  const cloneSamples = []
  const slabSamples = []
  const transferSamples = []
  for (let i = 0; i < rounds; i++) cloneSamples.push(cloneOnce(filled(byteLength)))
  for (let i = 0; i < rounds; i++) slabSamples.push(slabOnce(filled(byteLength)))
  for (let i = 0; i < rounds; i++) transferSamples.push(await transferOnce(filled(byteLength)))
  report.push({
    byteLength,
    structuredClone: summarize('structured-clone', cloneSamples),
    sharedSlabWrite: summarize('shared-slab-write', slabSamples),
    inProcessTransfer: summarize('in-process-transfer', transferSamples),
  })
}

const messageBytes = JSON.stringify({ id: 1, poseShared: { byteLength: 8 * 1024 * 1024, encoding: 'u8', generation: 1 } }).length
const out = {
  node: process.version,
  platform: process.platform,
  arch: process.arch,
  rounds: rounds - 1,
  warmupDropped: 1,
  descriptorBytes: messageBytes,
  note: 'structuredClone models MessagePortMain. Transfer detaches the source. The slab write is one memcpy into memory the receiver already maps; the posted descriptor is descriptorBytes and does not contain the payload.',
  results: report,
}
if (process.env.POSE_COPY_JSON) {
  mkdirSync(new URL('../test-results/', import.meta.url), { recursive: true })
  writeFileSync(new URL('../test-results/pose-terminal-copy.json', import.meta.url), JSON.stringify(out, null, 2))
}
console.log(JSON.stringify(out, null, 2))
