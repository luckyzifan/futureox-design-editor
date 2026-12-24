import { afterAll, beforeAll, expect, test, vi } from 'vitest'
import { pinDocumentCapacity } from './document-capacity'
import { importSvg } from './import-svg'
import { importSvgArtifact } from './import-svg-artifact'
import { installDom } from './test-dom'

// Pin a small trusted host admission before test-setup's beforeAll initializes
// the kernel so exact XML-element and design-layer boundaries stay cheap and
// deterministic. This is host policy, never derived from the SVG document.
const capacity = pinDocumentCapacity(4 * 1024 * 1024, 'test-host')
const maxDesignNodes = capacity.nodeCount
const maxXmlElements = maxDesignNodes * 2
const svg = (inner: string) => `<svg xmlns="http://www.w3.org/2000/svg" width="100" height="100">${inner}</svg>`
const strictBudget = { sourceChars: 16 * 1024 * 1024, fontBytes: 4 * 1024 * 1024, strictTree: true }
let host: ReturnType<typeof installDom>
beforeAll(() => {
  host = installDom(['DOMParser'])
})
afterAll(() => {
  host.window.close()
  vi.unstubAllGlobals()
})

function errorMessage(fn: () => unknown): string {
  try {
    fn()
  } catch (error) {
    return error instanceof Error ? error.message : String(error)
  }
  throw new Error('Expected SVG import to fail closed')
}

test('SVG XML element budget follows host capacity and reports actual count and limit', () => {
  const xmlElements = maxXmlElements + 64
  const message = errorMessage(() => importSvg(svg('<g/>'.repeat(xmlElements - 1))))
  expect(message).toContain('SVG 节点或层级超限')
  expect(message).toContain(`XML 元素数 ${xmlElements}`)
  expect(message).toContain(`超过上限 ${maxXmlElements}`)

  const strictMessage = errorMessage(() =>
    importSvg(svg('<g/>'.repeat(xmlElements - 1)), 'strict.svg', undefined, strictBudget),
  )
  expect(strictMessage).toContain(`XML 元素数 ${xmlElements}`)
  expect(strictMessage).toContain(`超过上限 ${maxXmlElements}`)
})

test('SVG logical design-node budget follows host document capacity and reports actual count and limit', () => {
  const fits = importSvg(svg('<rect width="1" height="1"/>'.repeat(maxDesignNodes - 1)))
  expect(Object.keys(fits.document.nodes)).toHaveLength(maxDesignNodes)

  const message = errorMessage(() => importSvg(svg('<rect width="1" height="1"/>'.repeat(maxDesignNodes))))
  expect(message).toContain('SVG 节点或层级超限')
  expect(message).toContain(`设计图层数 ${maxDesignNodes + 1}`)
  expect(message).toContain(`容量上限 ${maxDesignNodes}`)

  const strictMessage = errorMessage(() =>
    importSvg(svg('<rect width="1" height="1"/>'.repeat(maxDesignNodes)), 'strict.svg', undefined, strictBudget),
  )
  expect(strictMessage).toContain(`设计图层数 ${maxDesignNodes + 1}`)
  expect(strictMessage).toContain(`容量上限 ${maxDesignNodes}`)

  const artifactMessage = errorMessage(() =>
    importSvgArtifact(new TextEncoder().encode(svg('<rect width="1" height="1"/>'.repeat(maxDesignNodes))), 'svg'),
  )
  expect(artifactMessage).toContain(`设计图层数 ${maxDesignNodes + 1}`)
  expect(artifactMessage).toContain(`容量上限 ${maxDesignNodes}`)
})

test('SVG depth > 64 still fails closed with actual depth and limit while depth 64 is accepted', () => {
  const nested = (depth: number) => '<g>'.repeat(depth) + '<rect width="1" height="1"/>' + '</g>'.repeat(depth)
  expect(() => importSvg(svg(nested(64)))).not.toThrow()

  const message = errorMessage(() => importSvg(svg(nested(65))))
  expect(message).toContain('SVG 节点或层级超限')
  expect(message).toContain('层级深度 65')
  expect(message).toContain('上限 64')

  const strictMessage = errorMessage(() =>
    importSvg(svg(nested(65)), 'strict.svg', undefined, strictBudget),
  )
  expect(strictMessage).toContain('SVG artifact node/depth budget exceeded')
  expect(strictMessage).toContain('depth 65')
  expect(strictMessage).toContain('limit 64')
})

test('repeated use expansion cannot bypass the XML element traversal budget', () => {
  const tspans = Math.floor(maxXmlElements / 2) + 10
  const content = `<defs><g id="t"><text x="0" y="0">${'<tspan/>'.repeat(tspans)}X</text></g></defs><use href="#t"/><use href="#t"/>`
  expect(tspans + 4).toBeLessThanOrEqual(maxXmlElements)
  const message = errorMessage(() => importSvg(svg(content)))
  expect(message).toContain('SVG 节点或层级超限')
  expect(message).toContain(`XML 元素访问数 ${maxXmlElements + 1}`)
  expect(message).toContain(`超过上限 ${maxXmlElements}`)
})
