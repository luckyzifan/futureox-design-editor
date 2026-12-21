import { expect, test } from 'vitest'
import { blank, node, paint } from '../model'
import { Editor } from '../engine'
import { preparePaintForKind } from '../PaintEditor'

const cases = (['union', 'subtract', 'intersect', 'exclude'] as const).flatMap(operation =>
  (['linear', 'radial', 'angular'] as const).flatMap(kind =>
    (['factory', 'empty', 'custom'] as const).map(source => ({ operation, kind, source })),
  ),
)

test.each(cases)('$operation preserves $source stops when converting the result to $kind', ({ operation, kind, source }) => {
  const doc = blank()
  const bottom = node('ellipse', 0, 0, 100, 100)
  const top = node('ellipse', 40, 0, 100, 100)
  const fill = paint('#ff0000')
  if (source === 'empty') fill.stops = []
  if (source === 'custom') fill.stops = [
    { offset: 0, color: '#ff0000' },
    { offset: 0.35, color: '#00ff00' },
    { offset: 1, color: '#0000ff' },
  ]
  bottom.fills = [fill]
  top.fills = [structuredClone(fill)]
  doc.nodes[bottom.id] = bottom
  doc.nodes[top.id] = top
  doc.pages[0].children = [bottom.id, top.id]

  const editor = new Editor(doc)
  try {
    // Only subtract inherits the bottom operand; union/intersect/exclude inherit the top operand.
    const styleSourceId = operation === 'subtract' ? bottom.id : top.id
    const original = editor.state.doc.nodes[styleSourceId].fills[0]
    editor.select([top.id, bottom.id])
    editor.group(false, operation)
    const result = editor.state.doc.nodes[editor.state.selection[0]].fills[0]
    expect(result.kind).toBe('solid')
    expect(result.color).toBe(original.color)
    expect(preparePaintForKind(result, kind).stops).toEqual(preparePaintForKind(original, kind).stops)
  } finally {
    editor.dispose()
  }
})
