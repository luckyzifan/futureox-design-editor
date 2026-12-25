import { expect, test } from 'vitest'
import { renderToStaticMarkup } from 'react-dom/server'
import { Scene } from './Renderer'
import { blank, effect, node, paint, validateDocument } from './model'
import { defaultShaderDefinition } from './shader-model'

test('SVG renderer embeds bounded local shader fill previews and shader effect filters', () => {
  const doc = blank('Shader SVG 5861')
  const shape = node('rectangle', 0, 0, 32, 32)
  shape.fills = [paint('#818cf8', 'shader')]
  shape.fills[0].shader = defaultShaderDefinition('svg-fill', 'SVG Fill')
  shape.effects = [effect('shader')]
  shape.effects[0].shader = defaultShaderDefinition('svg-effect', 'SVG Effect')
  shape.effects[0].opacity = 0.5
  doc.nodes[shape.id] = shape
  doc.pages[0].children = [shape.id]
  doc.schemaVersion = 44
  validateDocument(doc)
  const svg = renderToStaticMarkup(<svg><Scene doc={doc} pageId={doc.pages[0].id} exporting /></svg>)
  expect(svg).toContain(`id="paint-${shape.id}-0"`)
  expect(svg).toContain('data:image/png;base64,')
  expect(svg).toContain('<feImage')
  expect(svg).toContain('feComponentTransfer')
  expect(svg).toContain('slope="0.5"')
})
