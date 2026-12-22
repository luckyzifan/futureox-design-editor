import { expect,test } from 'vitest'
import { strFromU8,strToU8,unzipSync,zipSync } from 'fflate'
import { blank,defaultTextStyle,node,validateDocument } from './model'
import { importFig } from './import-fig'
import { export_fig_json } from './generated/design-kernel/design_kernel'

test('self-exported FIG restores a fixed Sketch paragraph, ordinary FIG keeps pixel segment metrics', () => {
  const doc=blank('Fixed paragraph'), text=node('text',0,0,160,70)
  doc.schemaVersion=38
  text.text='A😀\nB'; text.fontSize=20
  text.textStyle={...defaultTextStyle(),align:'center',lineBoxBaseline:'sketch-font-leading'}
  const para={align:'center' as const,minimumLineHeight:26,maximumLineHeight:26,spacing:0,indent:0}
  text.textRuns=[{start:0,end:text.text.length,paragraph:para}]
  doc.nodes[text.id]=text;doc.pages[0].children=[text.id]
  const archive=export_fig_json(JSON.stringify(validateDocument(doc)))
  const imported=validateDocument(importFig(archive).document)
  const restored=Object.values(imported.nodes).find(n=>n.kind==='text')!
  expect(restored.textRuns?.[0]?.paragraph).toEqual(para)
  expect(restored.textRuns?.[0]?.lineHeight).toBeUndefined()
  expect(restored.text).toBe(text.text)
  const files=unzipSync(archive),meta=JSON.parse(strFromU8(files['meta.json']))
  expect(Object.keys(meta.futureox_text_line_box_baselines)).toHaveLength(1)
  delete meta.generator
  files['meta.json']=strToU8(JSON.stringify(meta))
  const external=validateDocument(importFig(zipSync(files)).document)
  const ordinary=Object.values(external.nodes).find(n=>n.kind==='text')!
  expect(ordinary.textRuns?.[0]?.paragraph).toBeUndefined()
  expect(ordinary.textRuns?.[0]?.lineHeight).toBeCloseTo(1.3)
})
