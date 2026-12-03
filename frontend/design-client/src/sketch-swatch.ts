import { validColor } from './color'
import { emptySystem } from './design-system'
import { uid, type DesignDocument } from './model'

/** The native color definition and the document variable share one UUID.
 * Do not add a new local asset to the first installed library or a collection
 * with multiple modes. The Rust exporter writes the current name and value. */
export function createSketchSwatch(doc:DesignDocument,name:string,color:string) {
  name=name.trim()
  if (!name || name.length>120 || !validColor(color,!!doc.colorManagement)) throw new Error('颜色变量无效')
  const system=doc.designSystem??=emptySystem()
  const collection='SketchColors'
  if (!system.collections[collection]) {
    system.collections[collection]={name:'Colors',modes:['Default'],defaultMode:'Default'}
    system.activeModes[collection]='Default'
  }
  if(system.collections[collection].modes.length!==1 || system.collections[collection].defaultMode!=='Default')
    throw new Error('本地颜色集合包含其他模式')
  const id=uid().toUpperCase()
  system.variables[id]={name,collection,kind:'color',values:{Default:color}}
  const fields=system.sketchContainers??={}
  fields.sketchSwatchVariables={...fields.sketchSwatchVariables as Record<string,string>,[id]:id}
  if (doc.schemaVersion<4) doc.schemaVersion=4
  return id
}
