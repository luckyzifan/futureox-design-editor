import { readFileSync } from 'node:fs'
import { expect, test } from 'vitest'
import { import_sketch_json } from './generated/design-kernel/design_kernel'
import { kernelLayout } from './kernel/picking'
import { validateDocument, type DesignDocument, type DesignNode } from './model'

function fixture(): { document: DesignDocument; source: DesignNode } {
  const bytes = readFileSync(new URL('../../../testing/fixtures/sketch-public-20261105/Simple-Sketch-Wireframe-Kit/wireframe_kit_chevalier.sketch', import.meta.url))
  const document = validateDocument(JSON.parse(import_sketch_json(bytes)).document)
  const source = Object.values(document.nodes).find(value =>
    value.text?.length === 815 && value.width === 260 && value.height === 356)
  if (!source) throw new Error('815-character fixed Sketch text was not imported')
  expect(source.styleRefs?.textStyle).toBeTruthy()
  return { document, source }
}

test('the production layout keeps a shared-style Sketch text layer own wrap and fixed baseline', () => {
  const { document, source } = fixture()
  expect(source.textStyle?.wrap).toBe(true)
  const resolved = kernelLayout(document).nodes[source.id]
  expect(resolved.textStyle?.wrap).toBe(true)
  expect(resolved.textStyle?.lineBoxBaseline).toBe(source.textStyle?.lineBoxBaseline)
  expect(resolved.width).toBe(260)
  expect(resolved.height).toBe(356)
  expect(resolved.text).toBe(source.text)
})
