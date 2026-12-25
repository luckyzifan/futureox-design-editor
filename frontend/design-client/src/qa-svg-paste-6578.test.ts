// @vitest-environment jsdom
import { afterEach,test,expect,vi } from 'vitest'
import { installTestGlobals } from './test-dom'
import {blank} from './model'
import {Editor} from './engine'
import {dispatchEditorCommand} from './editor-commands'
import {interfacePreference} from './interface-preference'
import {encodeDocumentBinary} from './kernel/binfmt'
afterEach(()=>{vi.unstubAllGlobals();interfacePreference.reset()})
for(const uiMode of ['figma','sketch'] as const)test(`${uiMode} actual paste contains valid geometry and undo/redo is exact`,async()=>{
 interfacePreference.set({uiMode,locale:'en'});const e=new Editor(blank('SVG paste')),before=encodeDocumentBinary(e.authoredDocument)
 const input='<svg xmlns="http://www.w3.org/2000/svg" width="100" height="100"><rect id="valid" width="100" height="100" fill="#3b82f6"/><circle id="zero" r="0"/><ellipse id="single" cx="50" cy="50" rx="40" fill="#ef4444"/></svg>'
 installTestGlobals({window:{...window,coreDesktop:{version:1,clipboard:{read:async()=>({status:'ok',svg:input})}}}})
 try{await dispatchEditorCommand(e,'paste');const out=e.authoredDocument,nodes=Object.values(out.nodes);expect(nodes.find(n=>n.name==='valid')).toMatchObject({width:100,height:100});expect(nodes.find(n=>n.name==='single')).toMatchObject({width:80,height:80});expect(nodes.some(n=>n.name==='zero')).toBe(false);const after=encodeDocumentBinary(out);expect(after).not.toEqual(before);e.undo();expect(encodeDocumentBinary(e.authoredDocument)).toEqual(before);e.redo();expect(encodeDocumentBinary(e.authoredDocument)).toEqual(after)}finally{e.dispose()}
})
