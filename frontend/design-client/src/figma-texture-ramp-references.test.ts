import { readFileSync, readdirSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { expect, test } from 'vitest'
import { decodePngRgba8 } from '../scripts/lib/png-rgba'
import { initSync, VectorEngine } from './generated/design-kernel/design_kernel'

type TextureRampCase = {
  id: string
  reference: string
  referenceSha256: string
  mappingNote: string
  document: object
  options: { width: number; height: number; [key: string]: unknown }
}

const pack = new URL('../public/fidelity/texture-ramps-2026-10-08/', import.meta.url)
const cases = JSON.parse(readFileSync(new URL('cases.json', pack), 'utf8')) as TextureRampCase[]
const provenance = JSON.parse(readFileSync(new URL('provenance.json', pack), 'utf8')) as {
  files: Record<string, string>
}
const wasm = readFileSync(new URL('../public/kernel/design_kernel_bg.wasm', import.meta.url))
initSync({ module: wasm })

test('#2478 texture-ramp pack maps every pinned PNG, including texture controls, exactly', () => {
  const expectedIds = [
    'TextureRamp-x-0', 'TextureRamp-x-8', 'TextureRamp-x-16',
    'TextureRamp-y-0', 'TextureRamp-y-8', 'TextureRamp-y-16',
  ]
  expect(cases.map(entry => entry.id)).toEqual(expectedIds)
  expect(cases.map(entry => entry.reference).sort()).toEqual(
    readdirSync(pack).filter(name => name.endsWith('.png')).sort(),
  )
  for (const entry of cases) {
    const png = readFileSync(new URL(entry.reference, pack))
    const digest = createHash('sha256').update(png).digest('hex')
    expect(digest, entry.id).toBe(entry.referenceSha256)
    expect(digest, entry.id).toBe(provenance.files[entry.reference])

    const expected = decodePngRgba8(png, entry.options)
    const engine = new VectorEngine()
    try {
      engine.load_document(JSON.stringify(entry.document))
      const actual = engine.render_rgba(
        JSON.stringify({ ...entry.options, rasterProfile: 'figmaBrowser' }),
      )
      expect(actual.length, entry.id).toBe(expected.length)
      expect(Buffer.compare(Buffer.from(actual), expected), entry.id).toBe(0)
    } finally {
      engine.free()
    }
  }
})
