import { hydrateDocumentValue } from '../src/document-compact-json'
import type { DesignDocument } from '../src/model'
import { matchingVariantFixture, variantId as id } from './ghent-variant-fixture.ts'

/** FD supports authored slot trees. Sketch symbolInstance has no children. */
export function slotFixture(read:(bytes:Uint8Array)=>string) {
  const doc:DesignDocument=hydrateDocumentValue(JSON.parse(read(matchingVariantFixture())).document)
  doc.schemaVersion=38
  for(const [source,group,key] of [[4,60,'left'],[92,64,'right']] as const) {
    doc.nodes[id(source)].component!.slots={[key]:{name:'Body',targetKey:id(group)}}
  }
  const content=structuredClone(doc.nodes[id(61)])
  content.id=id(110)
  delete content.componentKey
  content.name='User Content'
  content.transform=[1,0,0,1,364,4]
  doc.nodes[content.id]=content
  doc.pages[0].children.push(content.id)
  return doc
}
