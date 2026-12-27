import { expect, test, vi } from 'vitest'
import { blank, node, defaultSizing, defaultTextStyle, type DesignNode } from '../model'
import { emptySystem } from '../design-system'
import { freezeOwnedDocument } from '../immutable-document'
import { TranslationPreviewPlan } from './translation-preview'

function label() {
  const doc = blank()
  const frame = node('frame', 0, 0, 400, 300)
  const text = node('text', 20, 30, 88, 27)
  text.text = '指标名称'
  text.fontSize = 22
  text.textStyle = defaultTextStyle()
  text.textRuns = [{ start: 0, end: 4, weight: 500 }]
  text.sizing = { ...defaultSizing(), width: 'hug', height: 'hug' }
  text.constraints = { horizontal: 'scale', vertical: 'scale', referenceWidth: 400, referenceHeight: 300 }
  const signature = structuredClone({
    text: text.text, textStyle: text.textStyle, fontSize: text.fontSize, textRuns: text.textRuns, sizing: text.sizing,
  })
  const box = { format: 'fig', width: text.width, height: text.height, signature }
  doc.designSystem = { ...emptySystem(), sketchContainers: { textSourceLayouts: { [text.id]: box } } }
  frame.children = [text.id]
  doc.nodes = { [frame.id]: frame, [text.id]: text }
  doc.pages[0].children = [frame.id]
  const patch = (transform: DesignNode['transform'] = [0, 1, -1, 0, 10, 10]) => ({ [text.id]: { transform } })
  const plan = () => new TranslationPreviewPlan(doc, [text.id], undefined, 'document-pose')
  return { doc, frame, text, box, plan, patch }
}

test('only the document pose can rotate a retained, fixed-point label', () => {
  const { doc, plan, patch, text } = label()
  expect(plan().acceptsAffine(patch())).toBe(false)
  freezeOwnedDocument(doc)
  const pose = plan()
  expect(pose.acceptsAffine(patch())).toBe(true)
  const s = Math.sin(.3), c = Math.cos(.3)
  expect(pose.acceptsAffine(patch([c, s, -s, c, 12.5, 30.25]))).toBe(true)
  expect(new TranslationPreviewPlan(doc, [text.id]).acceptsAffine(patch())).toBe(false)
  expect(pose.accepts(patch())).toBe(false)
  for (const m of [[0, -1, -1, 0, 0, 0], [1, .01, 0, 1, 0, 0], [0, 2, -2, 0, 0, 0], [0, 1, -1, 0, 0, NaN]]) {
    expect(pose.acceptsAffine(patch(m as DesignNode['transform']))).toBe(false)
  }
  expect(pose.acceptsAffine({ [text.id]: { ...patch()[text.id], width: 89 } })).toBe(false)
  vi.stubEnv('VITE_DESIGN_EARLY_AUTHORITATIVE_SYNC', '0')
  try { expect(plan().acceptsAffine(patch())).toBe(false) } finally { vi.unstubAllEnvs() }
})

test('a changed source, unresolved dimensions or dependent layout requires the full solve', () => {
  const changes: ((value: ReturnType<typeof label>) => void)[] = [
    ({ doc }) => { delete doc.designSystem!.sketchContainers!.textSourceLayouts },
    ({ box }) => { box.format = 'unknown' },
    ({ text }) => { text.width += .001 },
    ({ text }) => { text.text += '!' },
    ({ text }) => { text.fontSize++ },
    ({ text }) => { text.textRuns![0].weight = 600 },
    ({ text }) => { text.textStyle!.fontId = 'different' },
    ({ text, box }) => { text.textStyle!.wrap = box.signature.textStyle.wrap = true },
    ({ text }) => { text.constraints!.referenceHeight = 301 },
    ({ text }) => { text.constraints!.horizontal = 'stretch' },
    ({ text }) => { text.transform[0] = 2 },
    ({ frame }) => { frame.booleanOperation = 'subtract' },
  ]
  for (const change of changes) {
    const value = label()
    change(value)
    freezeOwnedDocument(value.doc)
    expect(value.plan().acceptsAffine(value.patch()), String(change)).toBe(false)
  }
})
