import { expect, test } from 'vitest'
import { blank, defaultLayout, defaultSizing, node } from './model'
import { devHandoffCode } from './dev-handoff'

for (const mode of ['horizontal', 'vertical'] as const) {
  for (const justify of ['start', 'center', 'end', 'space-between'] as const) {
    for (const lineGap of [0, 7, 13] as const) {
      test(`Compose ${mode} wrap ${justify}, lineGap ${lineGap}`, () => {
        const doc = blank('Wrap handoff')
        const frame = node('frame', 0, 0, 220, 220)
        frame.layout = {...defaultLayout(), mode, wrap:true, justify, align:'center', gap:10, lineGap}
        const cells = Array.from({length:5}, (_, i) => {
          const cell = node('rectangle', 0, 0, 90, 90)
          cell.name = 'Cell ' + i
          cell.sizing = defaultSizing()
          doc.nodes[cell.id] = cell
          return cell.id
        })
        frame.children = cells
        doc.nodes[frame.id] = frame
        doc.pages[0].children = [frame.id]
        const compose = devHandoffCode(doc, doc.pages[0].id, [frame.id], 'compose').text
        const swift = devHandoffCode(doc, doc.pages[0].id, [frame.id], 'swiftui').text
        const h = mode === 'horizontal'
        const main = h ? 'horizontalArrangement' : 'verticalArrangement'
        const cross = h ? 'verticalArrangement' : 'horizontalArrangement'
        const mainAlign = justify === 'center' ? (h ? ', Alignment.CenterHorizontally' : ', Alignment.CenterVertically') : justify === 'end' ? (h ? ', Alignment.End' : ', Alignment.Bottom') : ''
        const mainValue = justify === 'space-between' ? 'Arrangement.SpaceBetween' : `Arrangement.spacedBy(10.dp${mainAlign})`
        const crossAlign = h ? 'Alignment.CenterVertically' : 'Alignment.CenterHorizontally'
        expect(compose).toContain(h?'FlowRow(modifier = Modifier.fillMaxSize()':'FlowColumn(modifier = Modifier.fillMaxSize()')
        expect(compose).toContain(`${main} = ${mainValue}`)
        expect(compose).toContain(`${cross} = Arrangement.spacedBy(${lineGap}.dp, ${crossAlign})`)
        expect(compose).toContain(`${h?'itemVerticalAlignment':'itemHorizontalAlignment'} = ${crossAlign}`)
        expect(compose.match(/\/\/ Cell \d/g)).toHaveLength(5)
        expect(swift).toContain('non-wrapping approximation')
        frame.layout.wrap = false
        const ordinary = devHandoffCode(doc, doc.pages[0].id, [frame.id], 'compose').text
        expect(ordinary).toContain(h
          ? `Row(horizontalArrangement = ${mainValue}, verticalAlignment = ${crossAlign})`
          : `Column(verticalArrangement = ${mainValue}, horizontalAlignment = ${crossAlign})`)
        expect(ordinary).not.toContain('FlowRow(')
        expect(ordinary).not.toContain('FlowColumn(')
        expect(devHandoffCode(doc, doc.pages[0].id, [frame.id], 'swiftui').text).not.toContain('non-wrapping approximation')
      })
    }
  }
}
