import { expect, test } from 'vitest'
import { validateDesignSystemDocument } from './automation/design-system'
import {
  emptySystem,
  importDesignDependencies,
  isSketchLayoutReceiptBinding,
  remapDesignDependencies,
  type DesignSystem,
} from './design-system'
import { blank, node, paint } from './model'
import { sketchPreviewSnapshot } from './prototype-snapshot'
import {
  linkTextPathToSource,
  linkedTextPathSourceId,
  TEXT_PATH_SOURCE_BINDING,
} from './text-path-link'
import { createVariable, createVariableCollection, forceDeleteVariable, variableReferences } from './variable-editing'

function circleAndTextDoc() {
  const doc = blank('Text path + design system')
  doc.schemaVersion = 42
  const frame = node('frame', 0, 0, 200, 200)
  const circle = node('ellipse', 20, 20, 120, 120)
  circle.fills = [paint('#cccccc')]
  const label = node('text', 20, 20, 120, 120)
  label.text = 'Curved label'
  label.fills = [paint('#111111')]
  frame.children = [circle.id, label.id]
  doc.nodes[frame.id] = frame
  doc.nodes[circle.id] = circle
  doc.nodes[label.id] = label
  doc.pages[0].children = [frame.id]
  return { doc, frame, circle, label }
}

test('#6885 sketchTextPathSource is recognized as non-variable metadata and coexists with variables & shared styles in both creation orders', () => {
  expect(isSketchLayoutReceiptBinding(TEXT_PATH_SOURCE_BINDING)).toBe(true)

  // Direction A: create variables & shared style first, then attach text-on-path.
  const { doc: docA, frame: frameA, circle: circleA, label: labelA } = circleAndTextDoc()
  const colA = createVariableCollection(docA, 'Tokens', false, 'en')
  const colorVarA = createVariable(docA, colA, 'color', false, 'en')
  const styleIdA = 'style-heading'
  const sysA: DesignSystem = docA.designSystem ?? emptySystem()
  docA.designSystem = sysA
  sysA.styles[styleIdA] = {
    name: 'Heading',
    kind: 'text',
    value: { fontId: 'default', weight: 700, fontSize: 24 },
  }
  linkTextPathToSource(labelA, circleA.id)
  labelA.bindings = { ...(labelA.bindings ?? {}), 'fills.0.color': colorVarA }
  labelA.styleRefs = { textStyle: styleIdA }

  // Automation design-system validation must accept sketchTextPathSource alongside variable bindings & styles.
  expect(() => validateDesignSystemDocument(docA)).not.toThrow()
  expect(linkedTextPathSourceId(docA.nodes[labelA.id])).toBe(circleA.id)
  expect(docA.nodes[labelA.id].bindings?.['fills.0.color']).toBe(colorVarA)

  // Direction B: attach text-on-path first (no designSystem yet), then create variable collection & shared style.
  const { doc: docB, circle: circleB, label: labelB } = circleAndTextDoc()
  linkTextPathToSource(labelB, circleB.id)
  expect(() => validateDesignSystemDocument(docB)).not.toThrow()
  const colB = createVariableCollection(docB, 'Brand Tokens', false, 'en')
  const sysB = docB.designSystem ?? emptySystem()
  docB.designSystem = sysB
  sysB.styles['fill-style'] = {
    name: 'Primary Fill',
    kind: 'paint',
    value: [paint('#3366ff')],
  }
  expect(() => validateDesignSystemDocument(docB)).not.toThrow()
  expect(linkedTextPathSourceId(docB.nodes[labelB.id])).toBe(circleB.id)
  expect(docB.designSystem?.collections[colB]?.name).toBe('Brand Tokens')
  expect(docB.designSystem?.styles['fill-style']?.name).toBe('Primary Fill')

  // Copying/remapping dependencies and building prototype snapshots never treat sketchTextPathSource as a variable ID.
  const target = blank('Paste target')
  target.schemaVersion = 42
  const deps = importDesignDependencies(target, docA, [docA.nodes[circleA.id], docA.nodes[labelA.id]])
  expect(deps.variables.has(circleA.id)).toBe(false)
  expect(deps.variables.has(colorVarA)).toBe(true)
  const clonedLabel = structuredClone(docA.nodes[labelA.id])
  remapDesignDependencies(clonedLabel, deps)
  expect(linkedTextPathSourceId(clonedLabel)).toBe(circleA.id)

  const snapshot = sketchPreviewSnapshot(docA, frameA.id)
  expect(snapshot.designSystem?.variables[circleA.id]).toBeUndefined()
  expect(snapshot.designSystem?.variables[colorVarA]).toBeDefined()

  // Force-deleting a bound variable materializes its binding and never touches sketchTextPathSource.
  expect(variableReferences(docA, circleA.id)).toEqual([])
  forceDeleteVariable(docA, colorVarA)
  expect(linkedTextPathSourceId(docA.nodes[labelA.id])).toBe(circleA.id)
  expect(docA.nodes[labelA.id].bindings?.['fills.0.color']).toBeUndefined()

  // Unknown/forged binding keys still fail closed in design-system validation.
  const forged = structuredClone(docB)
  forged.nodes[labelB.id].bindings = {
    ...(forged.nodes[labelB.id].bindings ?? {}),
    forgedMetadataKey: circleB.id,
  }
  expect(() => validateDesignSystemDocument(forged)).toThrow(/Unknown variable|Missing variable/i)
})
