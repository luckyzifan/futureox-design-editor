import { expect, test } from 'vitest'
import {
  KERNEL_MODULE_SHARE_COMMAND,
  admissibleSharedKernelModule,
  certifiedKernelModuleSha256,
  postKernelModuleShare,
} from './module-sharing'

// A real, empty WASM module: adoption validation only checks the module type
// and the commit digest, never the module's internals.
const wasm = () => new WebAssembly.Module(new Uint8Array([0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00]))
const sha = 'a'.repeat(64)

test('adoption is certified only against a packaged build identity', () => {
  expect(certifiedKernelModuleSha256({ producerIdentityStatus: 2, producerBuildMode: 1, producerWasmInputSha256: sha })).toBe(sha)
  expect(certifiedKernelModuleSha256({ producerIdentityStatus: 1, producerBuildMode: 1, producerWasmInputSha256: sha })).toBeUndefined()
  expect(certifiedKernelModuleSha256({ producerIdentityStatus: 2, producerBuildMode: 2, producerWasmInputSha256: sha })).toBeUndefined()
  expect(certifiedKernelModuleSha256({ producerIdentityStatus: 2, producerBuildMode: 1, producerWasmInputSha256: 'not-a-digest' })).toBeUndefined()
  expect(certifiedKernelModuleSha256({})).toBeUndefined()
})

test('a module with the committed digest is accepted frozen and carries the bundled flag', () => {
  const module = wasm()
  const accepted = admissibleSharedKernelModule({ module, wasmSha256: sha, bundled: true }, sha)!
  expect(accepted.module).toBe(module)
  expect(accepted.wasmSha256).toBe(sha)
  expect(accepted.bundled).toBe(true)
  expect(Object.isFrozen(accepted)).toBe(true)
  // Only the exact boolean true certifies bundled bytes.
  expect(admissibleSharedKernelModule({ module, wasmSha256: sha, bundled: 'true' }, sha)!.bundled).toBe(false)
})

test('identity mismatch, missing certification and non-module payloads are rejected', () => {
  const module = wasm()
  expect(admissibleSharedKernelModule({ module, wasmSha256: 'b'.repeat(64), bundled: true }, sha)).toBeUndefined()
  expect(admissibleSharedKernelModule({ module, wasmSha256: sha, bundled: true }, undefined)).toBeUndefined()
  expect(admissibleSharedKernelModule({ module, wasmSha256: sha.toUpperCase(), bundled: true }, sha)).toBeUndefined()
  expect(admissibleSharedKernelModule({ module: {}, wasmSha256: sha, bundled: true }, sha)).toBeUndefined()
  expect(admissibleSharedKernelModule({ wasmSha256: sha, bundled: true }, sha)).toBeUndefined()
  expect(admissibleSharedKernelModule(null, sha)).toBeUndefined()
  expect(admissibleSharedKernelModule('module', sha)).toBeUndefined()
})

test('the handshake message carries the module and survives structured clone', () => {
  const module = wasm(), posted: unknown[] = []
  const target = { postMessage: (message: unknown) => { posted.push(message) } }
  expect(postKernelModuleShare(target, { module, wasmSha256: sha, bundled: true }, sha)).toBe(true)
  expect(posted).toHaveLength(1)
  expect(posted[0]).toEqual({ command: KERNEL_MODULE_SHARE_COMMAND, module, wasmSha256: sha, bundled: true })
  // Worker realms receive a structured clone of this exact message.
  const received = structuredClone(posted[0]) as { module: WebAssembly.Module }
  // The clone shares the compiled code but is its own module object.
  expect(received.module).toBeInstanceOf(WebAssembly.Module)
  expect(admissibleSharedKernelModule(received, sha)!.module).toBe(received.module)
  // No module, no certification or a mismatched digest sends nothing; a clone
  // failure is contained, not thrown.
  expect(postKernelModuleShare(target, undefined, sha)).toBe(false)
  expect(postKernelModuleShare(target, { module, wasmSha256: sha, bundled: true }, undefined)).toBe(false)
  expect(postKernelModuleShare(target, { module, wasmSha256: 'b'.repeat(64), bundled: true }, sha)).toBe(false)
  expect(posted).toHaveLength(1)
  expect(postKernelModuleShare({ postMessage: () => { throw new Error('DataCloneError') } }, { module, wasmSha256: sha, bundled: true }, sha)).toBe(false)
})