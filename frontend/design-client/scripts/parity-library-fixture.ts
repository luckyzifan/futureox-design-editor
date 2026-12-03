import { strFromU8, strToU8, zipSync, unzipSync } from 'fflate'
import { matchingOverrideFixture, variantId as id } from './ghent-variant-fixture.ts'

export const libraryA=id(351)
export const libraryB=id(352)
export const remoteId=(n:number)=>id(n).replace('16000000','17000000')

/** An existing consumer with embedded foreign masters, two explicit local
 * libraries and a new release of the second library. No external files. */
export function localLibraries() {
  const parts=unzipSync(matchingOverrideFixture()), pageKey='pages/'+id(2)+'.json'
  const source=JSON.parse(strFromU8(parts[pageKey]))
  const [set,instance]=source.layers
  const loose=(n:number,name:string)=>({_class:'symbolMaster',do_objectID:id(n),symbolID:id(n+10),
    name,layers:[],frame:{_class:'rect',x:n,y:230,width:48,height:36}})
  const badge=loose(401,'Forms/Badge'), legacy=loose(402,'Forms/Legacy')
  const place=(n:number,symbolID:string,name:string)=>({_class:'symbolInstance',symbolID,do_objectID:id(n),name,
    frame:{_class:'rect',x:0,y:n,width:48,height:36}})
  function archive(uuid:string,layers:unknown[],foreign:unknown[]=[]){
    const document=JSON.parse(strFromU8(parts['document.json']))
    document.do_objectID=uuid
    document.foreignSymbols=foreign
    return zipSync({...parts,'document.json':strToU8(JSON.stringify(document)),
      [pageKey]:strToU8(JSON.stringify({...source,name:uuid===id(350)?'Library Symbols':source.name,layers}))},{mtime:new Date(2026,0,1)})
  }
  const foreign=[set.layers[0],badge,legacy].map((master,index)=>({
    _class:'MSImmutableForeignSymbol',do_objectID:id(500+index),libraryID:libraryA,
    sourceLibraryName:'Original',symbolMaster:master,originalMaster:master,remoteToLocalIDMap:{},
  }))
  const consumer=archive(id(350),[instance,place(208,id(14),'Other'),place(209,id(411),'Badge'),
    place(210,id(412),'Legacy')],foreign)
  const a=archive(libraryA,[set,badge,legacy])
  const changed=JSON.parse(JSON.stringify([set,badge,loose(403,'Forms/Badge')]).replaceAll('16000000','17000000'))
  const target=changed[0].layers[0]
  target.style.fills[0].color.red=0
  target.style.fills[0].color.green=1
  const b=archive(libraryB,changed)
  target.style.fills[0].color.blue=1
  const update=archive(libraryB,changed)
  return {consumer,a,b,update}
}
