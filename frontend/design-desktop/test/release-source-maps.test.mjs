import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { createRequire } from 'node:module'
import test from 'node:test'
import { runtimeModuleSpecifiers } from '../scripts/release-component-inventory.mjs'
import { bundleAttribution } from '../scripts/release-source-maps.mjs'

const { parseAst } = createRequire(new URL('../../design-client/package.json', import.meta.url))('vite')
function file(path, role, text) {
  return {
    path,
    role,
    bytes: Buffer.byteLength(text),
    sha256: createHash('sha256').update(text).digest('hex'),
    text: () => text,
  }
}

test('TSX imports, re-exports and worker URLs use module syntax while editor text and type-only dependencies stay out', () => {
  const sample = [
    "import type { Option } from 'types-a'",
    "import { type Config } from 'types-b'",
    "import { type Item, run } from '@scope/runtime'",
    "export type { Only } from 'types-c'",
    "export { active } from './commands'",
    'const label = <p>{\'Populated layer(s) from "unused"\'}</p>',
    "// import 'also-unused'",
    "const load = () => import('./lazy?worker')",
    "new Worker(new URL('./render-worker.ts', import.meta.url))",
  ].join('\n')
  assert.deepEqual(runtimeModuleSpecifiers(sample, 'example.tsx', parseAst).sort(), [
    './commands',
    './lazy',
    './render-worker.ts',
    '@scope/runtime',
  ])
  assert.deepEqual(
    runtimeModuleSpecifiers('fn divide(n:f32) -> f32 { return n; }', 'kernel.wgsl', parseAst),
    [],
  )
})

test('only generated spans in the referenced packaged map identify chunk owners', () => {
  const at = 'resources/app.asar/renderer/'
  const chunk = file(at + 'assets/main.js', 'bundle', 'abc\ndef\n//# sourceMappingURL=../maps/main.js.map\n')
  const map = file(
    at + 'maps/main.js.map',
    'sourcemap',
    JSON.stringify({
      version: 3,
      file: 'main.js',
      names: [],
      sources: [
        '/private/build/node_modules/@scope/used/index.ts',
        'node_modules/unused/index.js',
        'node_modules/second/index.js',
      ],
      mappings: 'AAAA;AEAA',
    }),
  )
  const unrelated = file(at + 'vendor.js', 'bundle', '/* node_modules/unused */')
  const proof = bundleAttribution([chunk, map, unrelated])
  assert.deepEqual([...proof.byPackage.keys()].sort(), ['@scope/used', 'second'])
  const [artifact] = proof.byPackage.get('@scope/used')
  assert.deepEqual(artifact, {
    packagePath: chunk.path,
    sha256: chunk.sha256,
    bytes: chunk.bytes,
    mapPath: map.path,
    mapSha256: map.sha256,
  })
  assert.deepEqual(proof.unavailableMaps, [])
  assert.deepEqual(proof.invalidMaps, [])
})

test('missing, unrelated and malformed maps produce no runtime attribution', () => {
  const inputs = [
    file('app.asar/first.js', 'bundle', 'aa\n//# sourceMappingURL=absent.map'),
    file('app.asar/second.js', 'bundle', 'aa\n//# sourceMappingURL=https://example.invalid/map'),
    file('app.asar/third.js', 'bundle', 'aa\n//# sourceMappingURL=third.js.map'),
    file(
      'app.asar/third.js.map',
      'sourcemap',
      JSON.stringify({
        version: 3,
        file: 'other.js',
        sources: ['node_modules/unused/index.js'],
        mappings: 'AAAA',
      }),
    ),
    file('app.asar/fourth.js', 'bundle', 'aa\n//# sourceMappingURL=fourth.js.map'),
    file('app.asar/fourth.js.map', 'sourcemap', '{'),
  ]
  const proof = bundleAttribution(inputs)
  assert.equal(proof.byPackage.size, 0)
  assert.deepEqual(proof.unavailableMaps, ['app.asar/first.js', 'app.asar/second.js'])
  assert.deepEqual(proof.invalidMaps, ['app.asar/third.js.map', 'app.asar/fourth.js.map'])
})
