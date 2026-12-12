// Static markup of the Sketch border side picker and its per-side fields.
import { expect, test, vi } from 'vitest'
import { renderToStaticMarkup } from 'react-dom/server'
import { Editor } from './engine'
import { PendingEditContext } from './pending-edit-context'
import { SketchBorderControls } from './SketchBorderControls'
import { blank, node, stroke } from './model'
vi.mock('react', async original => {
  const actual = await original<typeof import('react')>()
  return { ...actual, useSyncExternalStore: (subscribe: any, snapshot: any, server: any) => actual.useSyncExternalStore(subscribe, snapshot, server || snapshot) }
})

function markup(sideWeights: [number, number, number, number]) {
  const doc = blank(), rect = node('rectangle', 0, 0, 100, 100)
  rect.strokes = [{ ...stroke(), width: 4, sideWeights }]
  doc.nodes = { [rect.id]: rect }; doc.pages[0].children = [rect.id]
  const editor = new Editor(doc)
  try {
    return renderToStaticMarkup(<PendingEditContext.Provider value={editor}>
      <SketchBorderControls nodes={[rect]} index={0} update={() => {}} scale={() => 1} widthField={null} positionField={null} />
    </PendingEditContext.Provider>)
  } finally { editor.dispose() }
}
const menu = (html: string) => [...html.matchAll(/<option[^>]*>([^<]*)<\/option>/g)].map(match => match[1])
const values = (html: string) => [...html.matchAll(/<input[^>]*aria-label="([^"]*)"[^>]*value="([^"]*)"/g)].map(match => [match[1], Number(match[2])])

test('Sketch border sides and their fields follow top, left, bottom, right', () => {
  const html = markup([1, 2, 3, 4])
  expect(menu(html)).toEqual(['全部', '上', '左', '下', '右', '自定义'])
  // sideWeights stays [top, right, bottom, left]; only the presentation order changes.
  expect(values(html)).toEqual([['上边粗细', 1], ['左边粗细', 4], ['下边粗细', 3], ['右边粗细', 2]])
})
