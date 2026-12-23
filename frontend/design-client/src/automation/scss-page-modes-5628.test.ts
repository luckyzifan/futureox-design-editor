import type { DesignDocument } from "../model"
import { expect, test } from 'vitest'
import { blank, node, paint } from '../model'
import { emptySystem } from '../design-system'
import { Editor } from '../engine'
import { stampKeys, insertInstance } from '../components'
import { encodeDocumentBinary, decodeDocumentBinary } from '../kernel/binfmt'
import { exportDesignCode } from './export'

for (const pageMode of ['Light', 'Dark'] as const) for (const override of [false,true]) for (const useInstance of [false,true]) {
  test(`SCSS retains page modes ${pageMode} override=${override} instance=${useInstance}`, () => {
    const doc = blank('Page mode SCSS'); doc.schemaVersion = 6
    doc.pages[0].variableModes = { theme: pageMode }
    const opposite = pageMode === 'Light' ? 'Dark' : 'Light'
    const other = { ...doc.pages[0], id: 'other-page', name: 'Other', children: [] as string[], variableModes: { theme: opposite } }
    doc.pages.push(other)
    const system = doc.designSystem = emptySystem()
    system.collections.theme = { name: 'Theme', modes: ['Light','Dark'], defaultMode: 'Light' }
    system.variables.brand = { name: 'Brand', kind: 'color', collection: 'theme', values: { Light: '#ff0000', Dark: '#0000ff' } }
    system.variables.alias = { name: 'Alias', kind: 'color', collection: 'theme', values: { Light: { alias:'brand' }, Dark: { alias:'brand' } } }
    system.variables.size = { name: 'Size', kind: 'number', collection: 'theme', values: { Light: 20, Dark: 60 } }
    const frame = node('frame',0,0,100,50), child = node('rectangle',0,0,20,20); frame.children=[child.id]
    child.fills=[paint('#ff0000')];child.bindings={'fills.0.color':'alias',width:'size'}
    doc.nodes={[frame.id]:frame,[child.id]:child};doc.pages[0].children=[frame.id]
    let target=frame.id
    if(useInstance){frame.component={variants:{},properties:{}};stampKeys(doc,frame.id);target=insertInstance(doc,frame.id,doc.pages[0].id,{x:120,y:0})}
    if(override){const n=doc.nodes[target];if(n.instance)n.instance.overrides.$root={...n.instance.overrides.$root,variableModes:{theme:opposite}};else n.variableModes={theme:opposite}}
    const otherRect=node('rectangle',0,0,20,20);otherRect.fills=[paint('#ff0000')];otherRect.bindings={'fills.0.color':'alias',width:'size'};doc.nodes[otherRect.id]=otherRect;other.children.push(otherRect.id)
    const e=new Editor(doc)
    try {
      const bytes=encodeDocumentBinary(e.authoredDocument);const snapshot=e.state.doc;const expected=override?opposite:pageMode
      const verify=(pageId:string,id:string,mode:string)=>{
        const plain=exportDesignCode(snapshot,{pageId,nodeIds:[id]}),out=exportDesignCode(snapshot,{pageId,nodeIds:[id],syntax:'scss'});
        expect(out.css).toBe(plain.css);expect(out.html).toBe(plain.html)
        expect(out.css).toContain(mode==='Dark'?'background-color:#0000ff':'background-color:#ff0000');expect(out.css).toContain(mode==='Dark'?'width:60px':'width:20px')
        expect(out.scss).toContain('background-color:$Alias');expect(out.scss).toContain('width:#{$Size}px');expect(out.warnings.some(w=>w.code==='SCSS_COLOR_MISMATCH'||w.code==='SCSS_NUMBER_MISMATCH')).toBe(false)
      }
      verify(doc.pages[0].id,target,expected);verify(other.id,otherRect.id,opposite)
      expect(encodeDocumentBinary(e.authoredDocument)).toEqual(bytes);expect(encodeDocumentBinary((decodeDocumentBinary(bytes) as DesignDocument))).toEqual(bytes)
    } finally { e.dispose() }
  })
}
