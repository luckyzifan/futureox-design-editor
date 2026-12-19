import { parseDocumentJson } from './document-compact-json'
import { expect, test } from 'vitest'
import { export_sketch_json, import_sketch_json, validate_document_json } from './generated/design-kernel/design_kernel'

function document(version: number, fixed: boolean) {
  return {
    schemaVersion: version,
    id: 'd',
    name: 'Fixed scroll',
    pages: [{ id: 'p', name: 'Page', background: '#ffffff', children: ['f'] }],
    nodes: {
      f: {
        id: 'f', kind: 'frame', name: 'Board', width: 80, height: 120,
        prototypeOverflow: 'vertical', children: ['r'],
      },
      r: {
        id: 'r', kind: 'rectangle', name: 'Header', width: 80, height: 24,
        ...(fixed ? { fixedToViewport: true } : {}),
        fills: [{ kind: 'solid', color: '#2266cc', opacity: 1 }],
      },
    },
  }
}

test('schema 36 renders its admission and schema 37 fixed position exports a Sketch archive', () => {
  const plain = JSON.stringify(document(36, false))
  expect(() => validate_document_json(plain)).not.toThrow()
  const rejected = JSON.stringify(document(36, true))
  expect(() => validate_document_json(rejected)).toThrow(/Fixed scrolling position requires document schema 37/)
  const pinned = JSON.stringify(document(37, true))
  expect(() => validate_document_json(pinned)).not.toThrow()
  const bytes = export_sketch_json(pinned)
  expect(bytes.byteLength).toBeGreaterThan(32)
  const reopened = parseDocumentJson(import_sketch_json(bytes)) as { document: { schemaVersion: number; nodes: Record<string, { name?: string; fixedToViewport?: boolean }> } }
  expect(reopened.document.schemaVersion).toBeGreaterThanOrEqual(37)
  const header = Object.values(reopened.document.nodes).find(node => node.name === 'Header')
  expect(header?.fixedToViewport).toBe(true)
})
