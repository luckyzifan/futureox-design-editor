/** Strict reference gate through the real worker and both browser GPU backends. */
import { readFile, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { command, runProof, sha256 } from './exact-prefix-proof-utils'
import { pythonCommand } from './lib/resolve-tools'

if (!process.env.DESIGN_FIGMA_REFERENCES) throw Error('Set DESIGN_FIGMA_REFERENCES to the directory containing cases.json')
const rasterProfile = process.argv.find(arg => arg.startsWith('--raster-profile='))?.slice('--raster-profile='.length) ?? 'figmaSoftware'
if (rasterProfile !== 'figma' && rasterProfile !== 'figmaSoftware' && rasterProfile !== 'figmaBrowser') {
  throw Error('Expected --raster-profile=figma, figmaBrowser or figmaSoftware')
}
// The browser PNG profile is implemented by the CPU exporter.
const backends: ('cpu' | 'webgpu' | 'webgl2')[] = rasterProfile === 'figmaBrowser' ? ['cpu'] : ['cpu', 'webgpu', 'webgl2']
const references = resolve(process.env.DESIGN_FIGMA_REFERENCES)
const casesFile = join(references, 'cases.json')
const cases = JSON.parse(await readFile(casesFile, 'utf8'))
if (!Array.isArray(cases) || !cases.length || new Set(cases.map(c => c.id)).size !== cases.length)
  throw Error('Reference cases must be nonempty and unique')
for (const c of cases)
  if (sha256(await readFile(join(references, c.reference))) !== c.referenceSha256)
    throw Error(`Reference changed: ${c.id}`)
const decoded = await command(pythonCommand(), ['-c', `
import base64,json,sys
from pathlib import Path
from PIL import Image
p=Path(sys.argv[1]);cases=json.loads((p/'cases.json').read_text());result=[]
for case in cases:
    image=Image.open(p/case['reference']).convert('RGBA')
    assert image.size==(case['options']['width'],case['options']['height'])
    result.append(base64.b64encode(image.tobytes()).decode('ascii'))
print(json.dumps(result))
`, references])
const expected: string[] = JSON.parse(decoded.stdout)

await runProof('forma-figma-software', [casesFile, ...cases.map(c => join(references, c.reference))], async proof => {
  if (proof.prepareOnly) return { cases: cases.length, profiles: [rasterProfile], backends }
  const rows = await proof.browser(async page => {
    return page.evaluate(async ({ cases, expected, rasterProfile, backends }) => {
      const { KernelClient } = await import('/src/kernel/client.ts')
      const { initializeKernelModule } = await import('/src/kernel/module.ts')
      const { GraphApi } = await import('/src/generated/design-kernel/design_kernel.js')
      await initializeKernelModule()
      const client = new KernelClient()
      const records = []
      try {
        for (let index = 0; index < cases.length; index++) {
          const c = cases[index]
          const reference = Uint8Array.from(atob(expected[index]), x => x.charCodeAt(0))
          // Reference packs use the Rust wire format, which permits omitted node defaults.
          const graph = new GraphApi(JSON.stringify(c.document))
          let document
          try {
            document = JSON.parse(graph.document_json())
          } finally {
            graph.free()
          }
          // figmaBrowser belongs to the individual export; authored documents cannot select it.
          const scene = rasterProfile === 'figmaBrowser' ? document : { ...document, rasterProfile }
          let cpu: Uint8Array | undefined
          for (const backend of backends) {
            const result = await client.render(
              scene,
              { ...c.options, rasterProfile }, false, backend, true,
            )
            result.bitmap?.close()
            if (result.backend !== backend || !result.bytes || result.bytes.length !== reference.length)
              throw Error(`Missing ${backend} readback or unexpected fallback: ${c.id}`)
            if (backend === 'cpu') cpu = new Uint8Array(result.bytes)
            let differentPixels = 0, maxChannelError = 0, cpuDifferentPixels = 0
            for (let i = 0; i < reference.length; i += 4) {
              let different = false, cpuDifferent = false
              for (let ch = 0; ch < 4; ch++) {
                const delta = Math.abs(result.bytes[i + ch] - reference[i + ch])
                maxChannelError = Math.max(maxChannelError, delta)
                different ||= delta !== 0
                cpuDifferent ||= result.bytes[i + ch] !== cpu![i + ch]
              }
              differentPixels += Number(different)
              cpuDifferentPixels += Number(cpuDifferent)
            }
            records.push({ id: c.id, backend, rasterProfile, differentPixels, maxChannelError, cpuDifferentPixels,
              referenceSha256: c.referenceSha256, rgba: Array.from(result.bytes), stats: result.stats })
          }
        }
      } finally { client.dispose() }
      return records
    }, { cases, expected, rasterProfile, backends })
  })
  const records = []
  for (let i = 0; i < rows.length; i++) {
    const { rgba, ...row } = rows[i]
    const bytes = Uint8Array.from(rgba)
    await writeFile(join(proof.output, `${i}-${row.backend}.rgba`), bytes, { flag: 'wx' })
    records.push({ ...row, rgbaSha256: sha256(bytes) })
  }
  await proof.write('comparisons.json', records)
  const failures = records.filter(r => r.differentPixels || r.cpuDifferentPixels)
  if (failures.length) throw Error(`${failures.length}/${records.length} strict reference comparisons failed; see comparisons.json`)
  return { cases: cases.length, rasterProfile, backends, comparisons: records.length, differentPixels: 0 }
})
