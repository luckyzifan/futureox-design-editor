import { expect, it } from 'vitest'
import { Editor } from '../../engine'
import { blank } from '../../model'
import { openPlugin, parsePluginManifest } from './index'
it('only adds default-locale numeric comparisons for plain explicit opt-in', async () => {
  const e=new Editor(blank('numeric collation'))
  const received:unknown[]=[]
  const manifest=parsePluginManifest({name:'QA collation',id:'qa.numeric.collation',api:'1.0.0',main:'code.js'})
  try {
    const run=await openPlugin(e,{manifest,ui:null,main:`
      const cmp = (a,b,options={numeric:true},locale) => Math.sign(a.localeCompare(b,locale,options))
      const hugeA = 'x' + '9'.repeat(55), hugeB = 'x1' + '0'.repeat(55)
      let nullReceiver = false
      try{String.prototype.localeCompare.call(null,'x',undefined,{numeric:true})}catch(e){nullReceiver=e instanceof TypeError}
      const plain = Object.create(null)
      plain.numeric=true
      figma.ui.postMessage({defaultNumeric:cmp('图层 2','图层 10'), leadingZero:cmp('layer 002','layer 2'),
        beyondPrecision:cmp(hugeA,hugeB), secondRun:cmp('A2 B3','A2 B15'), plain:cmp('layer 2','layer 10',{numeric:false}),
        explicitLocale:cmp('layer 2','layer 10',{numeric:true},'en'), otherOptions:cmp('layer 2','layer 10',{numeric:true,sensitivity:'base'}),
        inherited:cmp('layer 2','layer 10',Object.create({numeric:true})),
        nullPrototype:cmp('layer 2','layer 10',plain), argc:String.prototype.localeCompare.length, nullReceiver})
      figma.closePlugin()
    `},{onPostMessage:v=>received.push(v)})
    run.close()
    expect(received).toEqual([{defaultNumeric:-1,leadingZero:0,beyondPrecision:-1,secondRun:-1,plain:1,
      explicitLocale:1,otherOptions:1,inherited:1,nullPrototype:-1,argc:1,nullReceiver:true}])
  } finally {e.dispose()}
})
