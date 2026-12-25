import { expect, test } from 'vitest'
import { blank, node, paint } from '../model'
import { emptySystem } from '../design-system'
import { lintDesignDocument, parseCssColor, wcagContrastRatio } from './design-linter'

for(const foreground of ['color(display-p3 1 0 0)','color(display-p3-linear 1 0 0)']) for(const reversed of [false,true]) for(const bound of [false,true]) {
  test(`#6861 exact P3 text/ancestor contrast ${foreground} reversed=${reversed} bound=${bound}`,()=>{
    const d=blank('P3 contrast'); d.schemaVersion=6
    const frame=node('frame',0,0,200,120);const text=node('text',20,20,140,30);text.text='Read this';text.fontSize=14
    const fg=reversed?'#181818':foreground, bg=reversed?foreground:'#181818'
    frame.fills=[paint(bg)];text.fills=[paint(fg)];frame.children=[text.id];d.nodes={[frame.id]:frame,[text.id]:text};d.pages[0].children=[frame.id]
    if(bound){
      const ds=d.designSystem=emptySystem();ds.collections.c={name:'Colors',modes:['m'],defaultMode:'m'}
      ds.variables.p3={name:'Wide red',kind:'color',collection:'c',values:{m:foreground}}
      const n=reversed?frame:text;n.fills=[paint('#ff0000')];n.bindings={'fills.0.color':'p3'}
    }
    expect(wcagContrastRatio(parseCssColor(fg)!,parseCssColor(bg)!)).toBeGreaterThan(4.5)
    expect(lintDesignDocument(d,{contrast:'AA',rules:['wcag-contrast']}).findings).toHaveLength(0)
  })
}
test('sRGB red control still fails the AA threshold on dark background',()=>{
  const d=blank('sRGB control'),f=node('frame',0,0,120,100),t=node('text',10,10,100,20)
  f.fills=[paint('#181818')];t.fills=[paint('#ff0000')];t.text='Read this';t.fontSize=14;f.children=[t.id];d.nodes={[f.id]:f,[t.id]:t};d.pages[0].children=[f.id]
  expect(lintDesignDocument(d,{contrast:'AA',rules:['wcag-contrast']}).findings[0]?.message).toContain('4.44')
})
