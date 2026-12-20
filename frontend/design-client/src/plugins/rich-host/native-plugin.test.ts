import { expect, it } from 'vitest'
import { isNativePluginManifest, parseNativePluginManifest } from './native-plugin'

it('parses native CLI plugin manifests with portable executable paths', () => {
  expect(parseNativePluginManifest({
    schema: 'futureox.native-plugin@1',
    id: 'com.example.native.echo',
    name: 'Native Echo',
    executables: { 'darwin-arm64': '.\\bin\\echo', 'win32-x64': 'bin/echo.exe' },
    permissions: ['notify'],
  })).toEqual({
    schema: 'futureox.native-plugin@1',
    id: 'com.example.native.echo',
    name: 'Native Echo',
    version: '1.0.0',
    protocol: 1,
    executables: { 'darwin-arm64': 'bin/echo', 'win32-x64': 'bin/echo.exe' },
    permissions: ['notify'],
    networkDomains: [],
  })
  expect(isNativePluginManifest({ schema: 'futureox.native-plugin@1' })).toBe(true)
  expect(isNativePluginManifest({ schema: 'other' })).toBe(false)
})

it('rejects traversal, unknown platforms, permissions and reserved ids', () => {
  const base = {
    schema: 'futureox.native-plugin@1',
    id: 'com.example.native.echo',
    name: 'Native Echo',
    executables: { 'linux-x64': 'bin/echo' },
    permissions: [],
  }
  for (const raw of [
    { ...base, id: '__proto__' },
    { ...base, id: 'futureox.local.folder:bad' },
    { ...base, schema: 'futureox.native-plugin@2' },
    { ...base, permissions: ['write-file'] },
    { ...base, protocol: 3 },
    { ...base, networkDomains: ['https://evil.test', 4] },
    { ...base, executables: {} },
    { ...base, executables: { 'linux-x64': '../escape' } },
    { ...base, executables: { 'linux-x64': '/bin/sh' } },
    { ...base, executables: { 'plan9-mips': 'bin/echo' } },
  ]) expect(() => parseNativePluginManifest(raw)).toThrow()
})
