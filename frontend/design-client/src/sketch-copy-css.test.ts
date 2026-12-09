import {afterEach, expect, test, vi} from 'vitest'
import {Editor} from './engine'
import {interfacePreference} from './interface-preference'
import {blank,node,paint,stroke} from './model'
import {dispatchEditorCommand} from './editor-commands'
import {sketchCssAttributes} from './automation/export'
import {cssCopyNotice} from './clipboard-export'

function setup() {
  const d=blank('Copy')
  d.schemaVersion=38
  const a=node('rectangle',10,20,64,32)
  a.name='Chip */ <>'
  a.fills=[paint('#ff0000')]
  a.radii=[4,4,4,4]
  a.cornerStyle='angled'
  a.strokes=[{...stroke(),width:2,paint:paint('#0000ff')}]
  const b=node('rectangle',0,32,64,32)
  b.name='Unused'
  d.nodes={[a.id]:a,[b.id]:b}
  d.pages[0].children=[a.id,b.id]
  const editor=new Editor(d)
  editor.select([a.id])
  return {editor,a,b}
}
afterEach(()=>{interfacePreference.reset();vi.unstubAllGlobals()})
test('CSS copy includes only the selected appearance, corners and stroke with a safe layer name',()=>{
  const {editor,a,b}=setup()
  try{
    const result=sketchCssAttributes(editor.state.doc,editor.state.page,[a.id])
    expect(result.text).toContain('#ff0000')
    expect(result.text).toContain('border: 2px solid #0000ff;')
    expect(result.text).toContain('border-radius: 4px;')
    expect(result.text).toContain('corner-shape: bevel;')
    expect(result.text).not.toContain('*/ <>')
    expect(result.text).not.toContain('.design-scene')
    expect(result.text).not.toContain('Unused')
    const codes=result.warnings.map(w=>w.code)
    expect(codes).toContain('STROKE_APPROXIMATION')
    expect(cssCopyNotice(codes,true)).toContain('borders')
    expect(cssCopyNotice(codes,false)).toContain('边框')
    expect(sketchCssAttributes(editor.state.doc,editor.state.page,[a.id,b.id]).text).toContain('Unused')
  }finally{editor.dispose()}
})
test('the CSS command does not change document or history, and also copies in Figma',async()=>{
  const {editor}=setup()
  const writeText=vi.fn()
  vi.stubGlobal('navigator',{clipboard:{writeText}})
  try{
    const before=editor.authoredDocument
    interfacePreference.set({uiMode:'sketch',locale:'zh-CN'})
    await dispatchEditorCommand(editor,'sketch-copy-css')
    expect(writeText).toHaveBeenCalledTimes(1)
    expect(editor.state.message).toContain('边框')
    expect(editor.authoredDocument).toBe(before)
    expect(editor.canUndo).toBe(false)
    interfacePreference.set({uiMode:'figma'})
    await dispatchEditorCommand(editor,'sketch-copy-css')
    expect(writeText).toHaveBeenCalledTimes(2)
    expect(editor.authoredDocument).toBe(before)
  }finally{editor.dispose()}
})
test('copied CSS keeps a rotated layer orientation and drops world translation',()=>{
  const d=blank('Rotated CSS')
  d.schemaVersion=38
  const angle=30*Math.PI/180, cos=Math.cos(angle), sin=Math.sin(angle)
  const rect=node('rectangle',200,120,100,50)
  rect.fills=[paint('#e11d48')]
  rect.transform=[cos,sin,-sin,cos,200,120]
  d.nodes={[rect.id]:rect}
  d.pages[0].children=[rect.id]
  const css=sketchCssAttributes(d,d.pages[0].id,[rect.id]).text
  // Sketch keeps `transform: rotate(30deg)` on the copied appearance; the
  // authored world placement stays out of the clipboard declaration.
  expect(css).toContain('transform: rotate(30deg);')
  expect(css).not.toMatch(/matrix|translate|200px|120px/)
})
